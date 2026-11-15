# One SNS topic that every alarm publishes to, with an email subscription.
# The recipient must click the confirmation link AWS emails them once.

terraform {
  required_providers {
    aws = { source = "hashicorp/aws" }
  }
}

variable "name_prefix" {
  type = string
}

variable "alarm_emails" {
  type    = list(string)
  default = []
}

resource "aws_sns_topic" "alarms" {
  name              = "${var.name_prefix}-alarms"
  kms_master_key_id = "alias/aws/sns"
}

resource "aws_sns_topic_subscription" "email" {
  for_each  = toset(var.alarm_emails)
  topic_arn = aws_sns_topic.alarms.arn
  protocol  = "email"
  endpoint  = each.value
}

output "alarm_topic_arn" {
  value = aws_sns_topic.alarms.arn
}
