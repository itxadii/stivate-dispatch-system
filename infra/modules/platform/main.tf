# Composes the whole central DC system for one environment.
# envs/dev, envs/staging and envs/prod each call this once with their own settings.

terraform {
  required_providers {
    aws     = { source = "hashicorp/aws" }
    neon    = { source = "kislerdm/neon" }
    archive = { source = "hashicorp/archive" }
  }
}

variable "stage" {
  description = "dev | staging | prod"
  type        = string
  validation {
    condition     = contains(["dev", "staging", "prod"], var.stage)
    error_message = "stage must be dev, staging or prod."
  }
}

variable "project" {
  type    = string
  default = "dispatch"
}

variable "app_version" {
  type    = string
  default = "dev"
}

variable "lambda_dist_dir" {
  description = "Path to apps/api/dist (contains api/ and jobs/)"
  type        = string
}

variable "cognito_domain_prefix" {
  type = string
}

variable "alarm_emails" {
  type    = list(string)
  default = []
}

variable "neon_region_id" {
  type = string
}

variable "neon_org_id" {
  type    = string
  default = null
}

variable "neon_min_cu" {
  type    = number
  default = 0.25
}

variable "neon_max_cu" {
  type    = number
  default = 1
}

variable "neon_history_retention_seconds" {
  type    = number
  default = 86400
}

variable "api_reserved_concurrency" {
  type    = number
  default = 20
}

variable "api_throttle_rate" {
  type    = number
  default = 50
}

variable "api_throttle_burst" {
  type    = number
  default = 100
}

locals {
  name_prefix = "${var.project}-${var.stage}"
  ssm_prefix  = "/${var.project}/${var.stage}"
  is_prod     = var.stage == "prod"
}

module "monitoring" {
  source       = "../monitoring"
  name_prefix  = local.name_prefix
  alarm_emails = var.alarm_emails
}

module "neon" {
  source                    = "../neon"
  name                      = local.name_prefix
  stage                     = var.stage
  region_id                 = var.neon_region_id
  org_id                    = var.neon_org_id
  min_cu                    = var.neon_min_cu
  max_cu                    = var.neon_max_cu
  history_retention_seconds = var.neon_history_retention_seconds
  ssm_prefix                = local.ssm_prefix
}

module "stateful" {
  source                = "../stateful"
  name_prefix           = local.name_prefix
  cognito_domain_prefix = var.cognito_domain_prefix
  deletion_protection   = local.is_prod
  force_destroy_bucket  = !local.is_prod
}

module "api" {
  source               = "../api"
  name_prefix          = local.name_prefix
  stage                = var.stage
  source_dir           = "${var.lambda_dist_dir}/api"
  app_version          = var.app_version
  ssm_prefix           = local.ssm_prefix
  neon_url_param_name  = module.neon.pooled_url_param_name
  jwt_issuer           = module.stateful.issuer_url
  jwt_audiences        = [module.stateful.desktop_client_id]
  reserved_concurrency = var.api_reserved_concurrency
  throttle_rate        = var.api_throttle_rate
  throttle_burst       = var.api_throttle_burst
  alarm_topic_arn      = module.monitoring.alarm_topic_arn
}

module "jobs" {
  source              = "../jobs"
  name_prefix         = local.name_prefix
  stage               = var.stage
  source_dir          = "${var.lambda_dist_dir}/jobs"
  ssm_prefix          = local.ssm_prefix
  neon_url_param_name = module.neon.pooled_url_param_name
  data_bucket_name    = module.stateful.data_bucket_name
  data_bucket_arn     = module.stateful.data_bucket_arn
  alarm_topic_arn     = module.monitoring.alarm_topic_arn
}

# Values the desktop build and CI need. None of these are secret.
output "api_url" {
  value = module.api.api_url
}

output "cognito_user_pool_id" {
  value = module.stateful.user_pool_id
}

output "cognito_desktop_client_id" {
  value = module.stateful.desktop_client_id
}

output "cognito_login_domain" {
  value = module.stateful.login_domain
}

output "neon_direct_url_param" {
  description = "SSM parameter CI reads to run migrations"
  value       = module.neon.direct_url_param_name
}

output "data_bucket" {
  value = module.stateful.data_bucket_name
}

output "jobs_dlq_url" {
  value = module.jobs.dlq_url
}
