# Resources that hold data and must never be replaced:
#   - Cognito user pool, groups, desktop app client, managed login
#   - S3 bucket for nightly backups (and Phase 2 exports)
# Do not rename resources in this module: a changed address destroys and
# recreates the user pool, which deletes every user.

terraform {
  required_providers {
    aws = { source = "hashicorp/aws" }
  }
}

data "aws_region" "current" {}

data "aws_caller_identity" "current" {}

/* ------------------------------------------------------------------ */
/* Cognito                                                             */
/* ------------------------------------------------------------------ */
resource "aws_cognito_user_pool" "this" {
  name                = "${var.name_prefix}-users"
  user_pool_tier      = "ESSENTIALS"
  deletion_protection = var.deletion_protection ? "ACTIVE" : "INACTIVE"

  username_attributes      = ["email"]
  auto_verified_attributes = ["email"]

  # Admins invite users; nobody can sign themselves up.
  admin_create_user_config {
    allow_admin_create_user_only = true
  }

  password_policy {
    minimum_length                   = 12
    require_lowercase                = true
    require_uppercase                = true
    require_numbers                  = true
    require_symbols                  = false
    temporary_password_validity_days = 7
  }

  # TOTP available to everyone. It is enforced for admin/management roles by
  # policy in Phase 2 (operators on shared floor PCs keep it optional).
  mfa_configuration = "OPTIONAL"
  software_token_mfa_configuration {
    enabled = true
  }

  account_recovery_setting {
    recovery_mechanism {
      name     = "verified_email"
      priority = 1
    }
  }

  lifecycle {
    prevent_destroy = true
  }
}

locals {
  # Higher precedence number = lower priority in Cognito; the API picks the highest-ranked role anyway.
  groups = {
    org_admin       = { precedence = 1, description = "Everything, every warehouse" }
    warehouse_admin = { precedence = 2, description = "Manage own warehouse: lookups, masters, devices" }
    shift_lead      = { precedence = 3, description = "Own warehouse: complete, delete and edit recent completed dispatches" }
    viewer          = { precedence = 4, description = "Read-only access to every warehouse" }
    operator        = { precedence = 5, description = "Create and work dispatches in own warehouse" }
  }
}

resource "aws_cognito_user_group" "role" {
  for_each     = local.groups
  user_pool_id = aws_cognito_user_pool.this.id
  name         = each.key
  description  = each.value.description
  precedence   = each.value.precedence
}

resource "aws_cognito_user_pool_domain" "this" {
  domain                = var.cognito_domain_prefix
  user_pool_id          = aws_cognito_user_pool.this.id
  managed_login_version = 2
}

# Desktop app: public client (no secret), authorization code + PKCE through the
# system browser, redirect to a fixed localhost port.
resource "aws_cognito_user_pool_client" "desktop" {
  name         = "${var.name_prefix}-desktop"
  user_pool_id = aws_cognito_user_pool.this.id

  generate_secret                      = false
  allowed_oauth_flows_user_pool_client = true
  allowed_oauth_flows                  = ["code"]
  allowed_oauth_scopes                 = ["openid", "email", "profile"]
  supported_identity_providers         = ["COGNITO"]
  callback_urls                        = ["http://localhost:${var.desktop_callback_port}/callback"]
  logout_urls                          = ["http://localhost:${var.desktop_callback_port}/signed-out"]

  # Sign-in happens on the Cognito login page (OAuth code + PKCE above), so no direct
  # password flow is needed. With refresh-token rotation on, Cognito forbids
  # ALLOW_REFRESH_TOKEN_AUTH: the app refreshes via the login page's /oauth2/token
  # endpoint (grant_type=refresh_token). Leaving this list empty would make Cognito
  # fall back to defaults that include ALLOW_REFRESH_TOKEN_AUTH, so SRP is set explicitly.
  explicit_auth_flows           = ["ALLOW_USER_SRP_AUTH"]
  prevent_user_existence_errors = "ENABLED"
  enable_token_revocation       = true

  access_token_validity  = 60
  id_token_validity      = 60
  refresh_token_validity = 30
  token_validity_units {
    access_token  = "minutes"
    id_token      = "minutes"
    refresh_token = "days"
  }

  refresh_token_rotation {
    feature                    = "ENABLED"
    retry_grace_period_seconds = 10
  }
}

# Dev-only client for automated end-to-end checks: an admin can sign a test user
# in from the AWS CLI (admin-initiate-auth) without a browser. Not a public flow:
# ADMIN_USER_PASSWORD_AUTH needs AWS credentials with cognito-idp:AdminInitiateAuth.
resource "aws_cognito_user_pool_client" "smoke_test" {
  count        = var.enable_smoke_test_client ? 1 : 0
  name         = "${var.name_prefix}-smoke-test"
  user_pool_id = aws_cognito_user_pool.this.id

  generate_secret               = false
  explicit_auth_flows           = ["ALLOW_ADMIN_USER_PASSWORD_AUTH", "ALLOW_REFRESH_TOKEN_AUTH"]
  prevent_user_existence_errors = "ENABLED"
  enable_token_revocation       = true
  access_token_validity         = 15
  id_token_validity             = 15
  refresh_token_validity        = 1
  token_validity_units {
    access_token  = "minutes"
    id_token      = "minutes"
    refresh_token = "days"
  }
}

resource "aws_cognito_managed_login_branding" "desktop" {
  user_pool_id                = aws_cognito_user_pool.this.id
  client_id                   = aws_cognito_user_pool_client.desktop.id
  use_cognito_provided_values = true
}

/* ------------------------------------------------------------------ */
/* S3: backups (+ Phase 2 exports)                                     */
/* ------------------------------------------------------------------ */
resource "aws_s3_bucket" "data" {
  bucket        = "${var.name_prefix}-data-${data.aws_caller_identity.current.account_id}"
  force_destroy = var.force_destroy_bucket
}

resource "aws_s3_bucket_public_access_block" "data" {
  bucket                  = aws_s3_bucket.data.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_ownership_controls" "data" {
  bucket = aws_s3_bucket.data.id
  rule {
    object_ownership = "BucketOwnerEnforced"
  }
}

resource "aws_s3_bucket_versioning" "data" {
  bucket = aws_s3_bucket.data.id
  versioning_configuration {
    status = "Enabled"
  }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "data" {
  bucket = aws_s3_bucket.data.id
  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256"
    }
  }
}

resource "aws_s3_bucket_lifecycle_configuration" "data" {
  bucket = aws_s3_bucket.data.id

  rule {
    id     = "expire-backups"
    status = "Enabled"
    filter {
      prefix = "backups/"
    }
    expiration {
      days = var.backup_retention_days
    }
    noncurrent_version_expiration {
      noncurrent_days = 30
    }
  }

  rule {
    id     = "expire-exports"
    status = "Enabled"
    filter {
      prefix = "exports/"
    }
    expiration {
      days = 7
    }
  }
}

# Refuse anything that isn't TLS.
resource "aws_s3_bucket_policy" "data" {
  bucket = aws_s3_bucket.data.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Sid       = "DenyInsecureTransport"
      Effect    = "Deny"
      Principal = "*"
      Action    = "s3:*"
      Resource  = [aws_s3_bucket.data.arn, "${aws_s3_bucket.data.arn}/*"]
      Condition = { Bool = { "aws:SecureTransport" = "false" } }
    }]
  })
}
