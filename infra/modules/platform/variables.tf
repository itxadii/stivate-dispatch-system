# Inputs for platform.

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

variable "manage_neon" {
  description = <<-EOT
    true  = Terraform creates a Neon project for this environment and writes its
            connection strings to SSM.
    false = use an existing Neon project/branch (created with the neon CLI). Put its
            pooled and direct URLs into SSM yourself:
              /<project>/<stage>/neon-url         (pooled, used by Lambda)
              /<project>/<stage>/neon-url-direct  (direct, used by migrations)
            Nothing about Neon (including the password) is then held in Terraform state.
  EOT
  type        = bool
  default     = true
}

variable "enable_smoke_test_client" {
  description = "Dev only: extra Cognito app client that allows admin password sign-in from the CLI, for automated end-to-end checks."
  type        = bool
  default     = false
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
