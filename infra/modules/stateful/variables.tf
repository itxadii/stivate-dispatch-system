# Inputs for stateful.

variable "name_prefix" {
  description = "e.g. dispatch-prod"
  type        = string
}

variable "cognito_domain_prefix" {
  description = "Globally unique prefix for the Cognito login page, e.g. i3pl-dispatch-prod"
  type        = string
}

variable "desktop_callback_port" {
  description = "Fixed localhost port the desktop app listens on for the login redirect"
  type        = number
  default     = 47100
}

variable "enable_smoke_test_client" {
  description = "Create a CLI sign-in client (ADMIN_USER_PASSWORD_AUTH) for automated checks. Never in prod."
  type        = bool
  default     = false
}

variable "deletion_protection" {
  type    = bool
  default = true
}

variable "backup_retention_days" {
  type    = number
  default = 90
}

variable "force_destroy_bucket" {
  description = "Allow terraform destroy to empty the bucket (dev only)"
  type        = bool
  default     = false
}
