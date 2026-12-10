# Inputs for api.

variable "name_prefix" {
  type = string
}

variable "stage" {
  type = string
}

variable "source_dir" {
  type = string
}

variable "app_version" {
  type    = string
  default = "dev"
}

variable "ssm_prefix" {
  type = string
}

variable "neon_url_param_name" {
  type = string
}

variable "jwt_issuer" {
  type = string
}

variable "jwt_audiences" {
  description = "Cognito app client ids allowed to call the API"
  type        = list(string)
}

variable "throttle_rate" {
  type    = number
  default = 50
}

variable "throttle_burst" {
  type    = number
  default = 100
}

variable "reserved_concurrency" {
  type    = number
  default = 20
}

variable "alarm_topic_arn" {
  type = string
}
