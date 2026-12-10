# Values platform exposes to its caller.

# Values the desktop build and CI need. None of these are secret.
output "api_url" {
  value = module.api.api_url
}

output "cognito_user_pool_id" {
  value = module.stateful.user_pool_id
}

output "cognito_desktop_client_id" {
  value = module.stateful.desktop_client_id
}

output "cognito_login_domain" {
  value = module.stateful.login_domain
}

output "neon_direct_url_param" {
  description = "SSM parameter CI reads to run migrations"
  value       = local.neon_direct_param
}

output "data_bucket" {
  value = module.stateful.data_bucket_name
}

output "jobs_dlq_url" {
  value = module.jobs.dlq_url
}

output "cognito_smoke_test_client_id" {
  description = "Dev-only CLI sign-in client (empty when disabled)"
  value       = module.stateful.smoke_test_client_id
}

output "neon_pooled_url_param" {
  value = local.neon_pooled_param
}
