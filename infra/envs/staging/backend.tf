# Bucket name and region come from ../backend.hcl (created by infra/bootstrap),
# so the same code works in every AWS account.
terraform {
  backend "s3" {
    key          = "dispatch/staging/terraform.tfstate"
    encrypt      = true
    use_lockfile = true # native S3 locking, no DynamoDB table
  }
}
