# One-time setup per AWS account, applied by an admin from their own machine:
#   cd infra/bootstrap
#   terraform init && terraform apply -var 'environments=["dev","staging"]'   # non-prod account
#   terraform init && terraform apply -var 'environments=["prod"]'            # prod account
#
# Creates:
#   - the S3 bucket that holds Terraform state (versioned, KMS-encrypted, private)
#   - GitHub Actions OIDC trust, so CI never needs stored AWS keys
#   - one deploy role per GitHub environment, assumable only from this repo
#
# This root keeps its own state locally (terraform.tfstate here). Store that
# file somewhere safe or migrate it into the bucket after the first apply.

terraform {
  required_version = ">= 1.10"
  required_providers {
    aws = { source = "hashicorp/aws", version = "~> 6.0" }
  }
}

provider "aws" {
  region = var.aws_region
  default_tags {
    tags = { Project = "dispatch", ManagedBy = "terraform", Component = "bootstrap" }
  }
}

variable "aws_region" {
  type    = string
  default = "ap-south-1"
}

variable "github_repo" {
  description = "owner/repo allowed to deploy"
  type        = string
  default     = "itxadii/stivate-invoice-system-i3pl"
}

variable "environments" {
  description = "GitHub environments that deploy into THIS account, e.g. [\"dev\",\"staging\"] or [\"prod\"]"
  type        = list(string)
}

variable "deploy_policy_arn" {
  description = <<-EOT
    Policy attached to the deploy roles. Terraform must create IAM roles, Lambdas,
    API Gateway, Cognito, S3, SNS, SQS, Scheduler and SSM parameters, so this
    starts broad. Tighten to a custom policy once the resource set is stable.
  EOT
  type        = string
  default     = "arn:aws:iam::aws:policy/AdministratorAccess"
}

data "aws_caller_identity" "current" {}

/* ------------------------------------------------------------------ */
/* State bucket                                                        */
/* ------------------------------------------------------------------ */

resource "aws_kms_key" "state" {
  description             = "Encrypts Terraform state (contains the Neon connection string)"
  enable_key_rotation     = true
  deletion_window_in_days = 30
}

resource "aws_kms_alias" "state" {
  name          = "alias/dispatch-tfstate"
  target_key_id = aws_kms_key.state.key_id
}

resource "aws_s3_bucket" "state" {
  bucket = "dispatch-tfstate-${data.aws_caller_identity.current.account_id}"
  lifecycle {
    prevent_destroy = true
  }
}

resource "aws_s3_bucket_versioning" "state" {
  bucket = aws_s3_bucket.state.id
  versioning_configuration {
    status = "Enabled"
  }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "state" {
  bucket = aws_s3_bucket.state.id
  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm     = "aws:kms"
      kms_master_key_id = aws_kms_key.state.arn
    }
    bucket_key_enabled = true
  }
}

resource "aws_s3_bucket_public_access_block" "state" {
  bucket                  = aws_s3_bucket.state.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_policy" "state" {
  bucket = aws_s3_bucket.state.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Sid       = "DenyInsecureTransport"
      Effect    = "Deny"
      Principal = "*"
      Action    = "s3:*"
      Resource  = [aws_s3_bucket.state.arn, "${aws_s3_bucket.state.arn}/*"]
      Condition = { Bool = { "aws:SecureTransport" = "false" } }
    }]
  })
}

/* ------------------------------------------------------------------ */
/* GitHub Actions OIDC                                                 */
/* ------------------------------------------------------------------ */

resource "aws_iam_openid_connect_provider" "github" {
  url            = "https://token.actions.githubusercontent.com"
  client_id_list = ["sts.amazonaws.com"]
}

data "aws_iam_policy_document" "deploy_trust" {
  for_each = toset(var.environments)

  statement {
    actions = ["sts:AssumeRoleWithWebIdentity"]
    principals {
      type        = "Federated"
      identifiers = [aws_iam_openid_connect_provider.github.arn]
    }
    condition {
      test     = "StringEquals"
      variable = "token.actions.githubusercontent.com:aud"
      values   = ["sts.amazonaws.com"]
    }
    # Only jobs that run in this repo's GitHub environment of the same name.
    # Protect the "prod" environment in GitHub with required reviewers.
    condition {
      test     = "StringEquals"
      variable = "token.actions.githubusercontent.com:sub"
      values   = ["repo:${var.github_repo}:environment:${each.key}"]
    }
  }
}

resource "aws_iam_role" "deploy" {
  for_each             = toset(var.environments)
  name                 = "dispatch-deploy-${each.key}"
  assume_role_policy   = data.aws_iam_policy_document.deploy_trust[each.key].json
  max_session_duration = 3600
}

resource "aws_iam_role_policy_attachment" "deploy" {
  for_each   = toset(var.environments)
  role       = aws_iam_role.deploy[each.key].name
  policy_arn = var.deploy_policy_arn
}

# Plan-only role for pull requests: read access, can't change anything.
data "aws_iam_policy_document" "plan_trust" {
  statement {
    actions = ["sts:AssumeRoleWithWebIdentity"]
    principals {
      type        = "Federated"
      identifiers = [aws_iam_openid_connect_provider.github.arn]
    }
    condition {
      test     = "StringEquals"
      variable = "token.actions.githubusercontent.com:aud"
      values   = ["sts.amazonaws.com"]
    }
    # Pull requests, and the read-only "<stage>-plan" GitHub environments used for
    # PR plans, drift checks and the prod plan reviewers approve before apply.
    condition {
      test     = "StringEquals"
      variable = "token.actions.githubusercontent.com:sub"
      values = [
        "repo:${var.github_repo}:pull_request",
        "repo:${var.github_repo}:environment:staging-plan",
        "repo:${var.github_repo}:environment:prod-plan",
      ]
    }
  }
}

resource "aws_iam_role" "plan" {
  name               = "dispatch-plan-readonly"
  assume_role_policy = data.aws_iam_policy_document.plan_trust.json
}

resource "aws_iam_role_policy_attachment" "plan_readonly" {
  role       = aws_iam_role.plan.name
  policy_arn = "arn:aws:iam::aws:policy/ReadOnlyAccess"
}

# terraform plan needs to read state, take the lock file and decrypt state.
resource "aws_iam_role_policy" "plan_state" {
  name = "terraform-state"
  role = aws_iam_role.plan.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      { Effect = "Allow", Action = ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"], Resource = "${aws_s3_bucket.state.arn}/*.tflock" },
      { Effect = "Allow", Action = ["kms:Decrypt", "kms:Encrypt", "kms:GenerateDataKey"], Resource = aws_kms_key.state.arn },
      { Effect = "Allow", Action = ["ssm:GetParameter", "ssm:GetParameters"], Resource = "arn:aws:ssm:${var.aws_region}:${data.aws_caller_identity.current.account_id}:parameter/dispatch/*" },
    ]
  })
}

output "state_bucket" {
  value = aws_s3_bucket.state.bucket
}

output "deploy_role_arns" {
  value = { for k, r in aws_iam_role.deploy : k => r.arn }
}

output "plan_role_arn" {
  value = aws_iam_role.plan.arn
}
