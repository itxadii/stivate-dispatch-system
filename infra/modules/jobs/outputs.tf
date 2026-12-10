# Values jobs exposes to its caller.

output "function_name" {
  value = module.fn.function_name
}

output "dlq_url" {
  value = aws_sqs_queue.dlq.url
}
