# Composes the whole central DC system for one environment.
# envs/dev, envs/staging and envs/prod each call this once with their own settings.

terraform {
  required_providers {
    aws     = { source = "hashicorp/aws" }
    neon    = { source = "kislerdm/neon" }
    archive = { source = "hashicorp/archive" }
  }
}

locals {
  name_prefix = "${var.project}-${var.stage}"
  ssm_prefix  = "/${var.project}/${var.stage}"
  is_prod     = var.stage == "prod"

  neon_pooled_param = var.manage_neon ? module.neon[0].pooled_url_param_name : "${local.ssm_prefix}/neon-url"
  neon_direct_param = var.manage_neon ? module.neon[0].direct_url_param_name : "${local.ssm_prefix}/neon-url-direct"
}

module "monitoring" {
  source       = "../monitoring"
  name_prefix  = local.name_prefix
  alarm_emails = var.alarm_emails
}

module "neon" {
  count                     = var.manage_neon ? 1 : 0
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
  source                   = "../stateful"
  name_prefix              = local.name_prefix
  cognito_domain_prefix    = var.cognito_domain_prefix
  deletion_protection      = local.is_prod
  enable_smoke_test_client = var.enable_smoke_test_client && !local.is_prod
  force_destroy_bucket     = !local.is_prod
}

module "api" {
  source               = "../api"
  name_prefix          = local.name_prefix
  stage                = var.stage
  source_dir           = "${var.lambda_dist_dir}/api"
  app_version          = var.app_version
  ssm_prefix           = local.ssm_prefix
  neon_url_param_name  = local.neon_pooled_param
  jwt_issuer           = module.stateful.issuer_url
  jwt_audiences        = compact([module.stateful.desktop_client_id, module.stateful.smoke_test_client_id])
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
  neon_url_param_name = local.neon_pooled_param
  data_bucket_name    = module.stateful.data_bucket_name
  data_bucket_arn     = module.stateful.data_bucket_arn
  alarm_topic_arn     = module.monitoring.alarm_topic_arn
}
