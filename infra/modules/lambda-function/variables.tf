# Inputs for lambda-function.

variable "function_name" {
  type = string
}

variable "source_dir" {
  description = "Folder containing index.mjs produced by `npm run build` in apps/api"
  type        = string
}

variable "memory_mb" {
  type    = number
  default = 512
}

variable "timeout_seconds" {
  type    = number
  default = 15
}

variable "environment" {
  type    = map(string)
  default = {}
}

variable "policy_statements" {
  description = "Extra IAM statements for this function only"
  type = list(object({
    actions   = list(string)
    resources = list(string)
    conditions = optional(list(object({
      test     = string
      variable = string
      values   = list(string)
    })), [])
  }))
  default = []
}

variable "log_retention_days" {
  type    = number
  default = 30
}

variable "reserved_concurrency" {
  description = "Cap on concurrent executions (protects Neon from connection storms). -1 = no cap."
  type        = number
  default     = -1
}
