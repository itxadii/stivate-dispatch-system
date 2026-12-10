# Values neon exposes to its caller.

output "project_id" {
  value = neon_project.this.id
}

output "pooled_url_param_name" {
  value = aws_ssm_parameter.url_pooled.name
}

output "direct_url_param_name" {
  value = aws_ssm_parameter.url_direct.name
}
