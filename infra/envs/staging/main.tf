# staging environment: everything comes from modules/platform.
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
      Environment = "staging"
      ManagedBy   = "terraform"
    }
  }
}

# Like dev, staging doesn't manage Neon with Terraform (manage_neon = false below): its
# database is the "staging" branch of the existing Neon project, created with the neon CLI.
# The provider still has to be configured, so it gets a placeholder key. It makes no API
# calls, because staging has no Neon resources.
provider "neon" {
  api_key = "unused-neon-is-managed-outside-terraform-in-staging"
}

module "platform" {
  source = "../../modules/platform"

  stage                 = "staging"
  app_version           = var.app_version
  lambda_dist_dir       = "${path.root}/../../../apps/api/dist"
  cognito_domain_prefix = var.cognito_domain_prefix
  alarm_emails          = var.alarm_emails

  # Staging uses the existing Neon project's "staging" branch; its URLs are put into
  # SSM by hand (docs/INFRASTRUCTURE.md §3.7). The smoke-test client lets
  # `npm run smoke:staging` sign in from the CLI; the platform module never creates it in prod.
  manage_neon              = false
  enable_smoke_test_client = true

  neon_region_id                 = var.neon_region_id
  neon_org_id                    = var.neon_org_id
  neon_min_cu                    = 0.25
  neon_max_cu                    = 0.5
  neon_history_retention_seconds = 86400

  api_reserved_concurrency = 10
  api_throttle_rate        = 20
  api_throttle_burst       = 40
}
