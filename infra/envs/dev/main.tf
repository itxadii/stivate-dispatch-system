# dev environment: everything comes from modules/platform.
# Run from this folder:  terraform init -backend-config=../backend.hcl && terraform plan

terraform {
  required_version = ">= 1.10"
  required_providers {
    aws     = { source = "hashicorp/aws", version = "~> 6.0" }
    neon    = { source = "kislerdm/neon", version = "~> 0.18" }
    archive = { source = "hashicorp/archive", version = "~> 2.8" }
  }
}

provider "aws" {
  region = var.aws_region
  default_tags {
    tags = {
      Project     = "dispatch"
      Environment = "dev"
      ManagedBy   = "terraform"
    }
  }
}

# Dev doesn't manage Neon with Terraform (manage_neon = false below): its database is
# the "dev" branch of the existing Neon project, created with the neon CLI. The provider
# still has to be configured, so it gets a placeholder key. It makes no API calls,
# because dev has no Neon resources. Staging/prod read NEON_API_KEY from the environment.
provider "neon" {
  api_key = "unused-neon-is-managed-outside-terraform-in-dev"
}

module "platform" {
  source = "../../modules/platform"

  stage                 = "dev"
  app_version           = var.app_version
  lambda_dist_dir       = "${path.root}/../../../apps/api/dist"
  cognito_domain_prefix = var.cognito_domain_prefix
  alarm_emails          = var.alarm_emails

  # Dev uses the existing Neon project's "dev" branch (created with the neon CLI);
  # its URLs are put into SSM by hand, see docs/INFRASTRUCTURE.md.
  manage_neon              = false
  enable_smoke_test_client = true

  neon_region_id                 = var.neon_region_id
  neon_org_id                    = var.neon_org_id
  neon_min_cu                    = 0.25
  neon_max_cu                    = 0.5
  neon_history_retention_seconds = 21600

  api_reserved_concurrency = 5
  api_throttle_rate        = 20
  api_throttle_burst       = 40
}
