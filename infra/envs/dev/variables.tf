variable "aws_region" {
  type    = string
  default = "ap-south-1"
}

variable "app_version" {
  description = "Set by CI to the git tag or commit"
  type        = string
  default     = "local"
}

variable "cognito_domain_prefix" {
  description = "Globally unique; becomes <prefix>.auth.<region>.amazoncognito.com"
  type        = string
}

variable "alarm_emails" {
  type = list(string)
}

variable "neon_region_id" {
  type = string
}

variable "neon_org_id" {
  type    = string
  default = null
}
