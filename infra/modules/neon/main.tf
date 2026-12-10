# One Neon project per environment. Its connection strings go straight into
# SSM Parameter Store (SecureString), so nobody copies them by hand.

terraform {
  required_providers {
    aws  = { source = "hashicorp/aws" }
    neon = { source = "kislerdm/neon" }
  }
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
