# Inputs for neon.

variable "name" {
  description = "Project name, e.g. dispatch-prod"
  type        = string
}

variable "stage" {
  type = string
}

variable "region_id" {
  description = "Neon region id, e.g. aws-ap-southeast-1. Pick the closest region Neon offers."
  type        = string
}

variable "pg_version" {
  type    = number
  default = 17
}

variable "history_retention_seconds" {
  description = "Point-in-time restore window. Upper limit depends on the Neon plan."
  type        = number
  default     = 86400
}

variable "org_id" {
  description = "Neon organisation id (required for accounts that belong to a Neon org)"
  type        = string
  default     = null
}

variable "min_cu" {
  description = "Autoscaling floor in compute units (0.25 = smallest)"
  type        = number
  default     = 0.25
}

variable "max_cu" {
  description = "Autoscaling ceiling in compute units"
  type        = number
  default     = 1
}

variable "ssm_prefix" {
  description = "SSM path prefix, e.g. /dispatch/prod"
  type        = string
}
