# Scheduled jobs: EventBridge Scheduler → jobs Lambda, with retries and a
# dead-letter queue for runs that still fail.

terraform {
  required_providers {
    aws = { source = "hashicorp/aws" }
  }
}

variable "name_prefix" {
  type = string
}

variable "stage" {
  type = string
}

variable "source_dir" {
  type = string
}

variable "ssm_prefix" {
  type = string
}

variable "neon_url_param_name" {
  type = string
}

variable "data_bucket_name" {
  type = string
}

variable "data_bucket_arn" {
  type = string
}

variable "alarm_topic_arn" {
  type = string
}

variable "timezone" {
  type    = string
  default = "Asia/Kolkata"
}

variable "schedules" {
  description = "job name → cron expression (in var.timezone)"
  type        = map(string)
  default = {
    backup = "cron(0 3 * * ? *)" # 03:00 every night
  }
}

data "aws_region" "current" {}
data "aws_caller_identity" "current" {}

locals {
  ssm_path_arn = "arn:aws:ssm:${data.aws_region.current.region}:${data.aws_caller_identity.current.account_id}:parameter${var.ssm_prefix}/*"
}

module "fn" {
  source          = "../lambda-function"
  function_name   = "${var.name_prefix}-jobs"
  source_dir      = var.source_dir
  memory_mb       = 1024
  timeout_seconds = 300
  environment = {
    STAGE          = var.stage
    NEON_URL_PARAM = var.neon_url_param_name
    BACKUP_BUCKET  = var.data_bucket_name
  }
  policy_statements = [
    { actions = ["ssm:GetParameter"], resources = [local.ssm_path_arn] },
    {
      actions    = ["kms:Decrypt"]
      resources  = ["*"]
      conditions = [{ test = "StringEquals", variable = "kms:ViaService", values = ["ssm.${data.aws_region.current.region}.amazonaws.com"] }]
    },
    { actions = ["s3:PutObject"], resources = ["${var.data_bucket_arn}/backups/*"] },
  ]
}

resource "aws_sqs_queue" "dlq" {
  name                      = "${var.name_prefix}-jobs-dlq"
  message_retention_seconds = 1209600 # 14 days
  sqs_managed_sse_enabled   = true
}

data "aws_iam_policy_document" "scheduler_assume" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["scheduler.amazonaws.com"]
    }
    condition {
      test     = "StringEquals"
      variable = "aws:SourceAccount"
      values   = [data.aws_caller_identity.current.account_id]
    }
  }
}

resource "aws_iam_role" "scheduler" {
  name               = "${var.name_prefix}-scheduler-role"
  assume_role_policy = data.aws_iam_policy_document.scheduler_assume.json
}

resource "aws_iam_role_policy" "scheduler" {
  name = "${var.name_prefix}-scheduler-policy"
  role = aws_iam_role.scheduler.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      { Effect = "Allow", Action = "lambda:InvokeFunction", Resource = module.fn.function_arn },
      { Effect = "Allow", Action = "sqs:SendMessage", Resource = aws_sqs_queue.dlq.arn },
    ]
  })
}

resource "aws_scheduler_schedule" "job" {
  for_each = var.schedules

  name                         = "${var.name_prefix}-${each.key}"
  schedule_expression          = each.value
  schedule_expression_timezone = var.timezone

  flexible_time_window {
    mode = "OFF"
  }

  target {
    arn      = module.fn.function_arn
    role_arn = aws_iam_role.scheduler.arn
    input    = jsonencode({ job = each.key })

    retry_policy {
      maximum_retry_attempts       = 2
      maximum_event_age_in_seconds = 3600
    }

    dead_letter_config {
      arn = aws_sqs_queue.dlq.arn
    }
  }
}

resource "aws_cloudwatch_metric_alarm" "dlq" {
  alarm_name          = "${var.name_prefix}-jobs-failed"
  alarm_description   = "A scheduled job failed after all retries (see the jobs DLQ)"
  namespace           = "AWS/SQS"
  metric_name         = "ApproximateNumberOfMessagesVisible"
  dimensions          = { QueueName = aws_sqs_queue.dlq.name }
  statistic           = "Maximum"
  period              = 300
  evaluation_periods  = 1
  threshold           = 1
  comparison_operator = "GreaterThanOrEqualToThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = [var.alarm_topic_arn]
}

resource "aws_cloudwatch_metric_alarm" "errors" {
  alarm_name          = "${var.name_prefix}-jobs-lambda-errors"
  namespace           = "AWS/Lambda"
  metric_name         = "Errors"
  dimensions          = { FunctionName = module.fn.function_name }
  statistic           = "Sum"
  period              = 3600
  evaluation_periods  = 1
  threshold           = 1
  comparison_operator = "GreaterThanOrEqualToThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = [var.alarm_topic_arn]
}

output "function_name" {
  value = module.fn.function_name
}

output "dlq_url" {
  value = aws_sqs_queue.dlq.url
}
