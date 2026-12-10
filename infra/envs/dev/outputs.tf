output "api_url" {
  value = module.platform.api_url
}

output "cognito_user_pool_id" {
  value = module.platform.cognito_user_pool_id
}

output "cognito_desktop_client_id" {
  value = module.platform.cognito_desktop_client_id
}

output "cognito_login_domain" {
  value = module.platform.cognito_login_domain
}

output "neon_direct_url_param" {
  value = module.platform.neon_direct_url_param
}

output "data_bucket" {
  value = module.platform.data_bucket
}

output "jobs_dlq_url" {
  value = module.platform.jobs_dlq_url
}

output "cognito_smoke_test_client_id" {
  value = module.platform.cognito_smoke_test_client_id
}
