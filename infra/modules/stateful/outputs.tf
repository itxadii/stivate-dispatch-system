# Values stateful exposes to its caller.

output "user_pool_id" {
  value = aws_cognito_user_pool.this.id
}

output "user_pool_arn" {
  value = aws_cognito_user_pool.this.arn
}

output "issuer_url" {
  value = "https://cognito-idp.${data.aws_region.current.region}.amazonaws.com/${aws_cognito_user_pool.this.id}"
}

output "desktop_client_id" {
  value = aws_cognito_user_pool_client.desktop.id
}

output "smoke_test_client_id" {
  value = var.enable_smoke_test_client ? aws_cognito_user_pool_client.smoke_test[0].id : ""
}

output "login_domain" {
  value = "https://${aws_cognito_user_pool_domain.this.domain}.auth.${data.aws_region.current.region}.amazoncognito.com"
}

output "data_bucket_name" {
  value = aws_s3_bucket.data.bucket
}

output "data_bucket_arn" {
  value = aws_s3_bucket.data.arn
}
