# One Neon project per environment. Its connection strings go straight into
# SSM Parameter Store (SecureString), so nobody copies them by hand.

terraform {
  required_providers {
    aws  = { source = "hashicorp/aws" }
    neon = { source = "kislerdm/neon" }
  }
}

variable "name" {
  description = "Project name, e.g. dispatch-prod"
  type        = string
}

variable "stage" {
  type = string
}

variable "region_id" {
  description = "Neon region id, e.g. aws-ap-southeast-1. Pick the closest region Neon offers."
  type        = string
}

variable "pg_version" {
  type    = number
  default = 17
}

variable "history_retention_seconds" {
  description = "Point-in-time restore window. Upper limit depends on the Neon plan."
  type        = number
  default     = 86400
}

variable "org_id" {
  description = "Neon organisation id (required for accounts that belong to a Neon org)"
  type        = string
  default     = null
}

variable "min_cu" {
  description = "Autoscaling floor in compute units (0.25 = smallest)"
  type        = number
  default     = 0.25
}

variable "max_cu" {
  description = "Autoscaling ceiling in compute units"
  type        = number
  default     = 1
}

variable "ssm_prefix" {
  description = "SSM path prefix, e.g. /dispatch/prod"
  type        = string
}

resource "neon_project" "this" {
  name                      = var.name
  region_id                 = var.region_id
  pg_version                = var.pg_version
  history_retention_seconds = var.history_retention_seconds
  org_id                    = var.org_id

  # Scales between these sizes and suspends when idle; billed only while running.
  autoscaling_limit_min_cu = var.min_cu
  autoscaling_limit_max_cu = var.max_cu

  branch {
    name          = "main"
    database_name = "dispatch"
    role_name     = "dispatch_app"
  }

  # Never let Terraform delete a database by accident. To tear down a dev
  # environment, remove this block deliberately first.
  lifecycle {
    prevent_destroy = true
  }
}

# Pooled endpoint: used by Lambda (many short-lived connections).
resource "aws_ssm_parameter" "url_pooled" {
  name        = "${var.ssm_prefix}/neon-url"
  description = "Neon pooled connection string for the ${var.stage} API"
  type        = "SecureString"
  value       = neon_project.this.connection_uri_pooler
}

# Direct endpoint: used only by migrations in CI.
resource "aws_ssm_parameter" "url_direct" {
  name        = "${var.ssm_prefix}/neon-url-direct"
  description = "Neon direct connection string for ${var.stage} migrations"
  type        = "SecureString"
  value       = neon_project.this.connection_uri
}

output "project_id" {
  value = neon_project.this.id
}

output "pooled_url_param_name" {
  value = aws_ssm_parameter.url_pooled.name
}

output "direct_url_param_name" {
  value = aws_ssm_parameter.url_direct.name
}
