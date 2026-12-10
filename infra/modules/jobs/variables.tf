# Inputs for jobs.

variable "name_prefix" {
  type = string
}

variable "stage" {
  type = string
}

variable "source_dir" {
  type = string
}

variable "ssm_prefix" {
  type = string
}

variable "neon_url_param_name" {
  type = string
}

variable "data_bucket_name" {
  type = string
}

variable "data_bucket_arn" {
  type = string
}

variable "alarm_topic_arn" {
  type = string
}

variable "timezone" {
  type    = string
  default = "Asia/Kolkata"
}

variable "schedules" {
  description = "job name → cron expression (in var.timezone)"
  type        = map(string)
  default = {
    backup = "cron(0 3 * * ? *)" # 03:00 every night
  }
}
