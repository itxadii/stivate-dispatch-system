# Inputs for monitoring.

variable "name_prefix" {
  type = string
}

variable "alarm_emails" {
  type    = list(string)
  default = []
}
