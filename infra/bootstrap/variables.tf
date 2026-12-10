# Inputs for bootstrap.

variable "aws_region" {
  type    = string
  default = "ap-south-1"
}

variable "github_repo" {
  description = "owner/repo allowed to deploy"
  type        = string
  default     = "itxadii/stivate-dispatch-system"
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
