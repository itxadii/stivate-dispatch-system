# Values bootstrap exposes to its caller.

output "state_bucket" {
  value = aws_s3_bucket.state.bucket
}

output "deploy_role_arns" {
  value = { for k, r in aws_iam_role.deploy : k => r.arn }
}

output "plan_role_arn" {
  value = aws_iam_role.plan.arn
}
