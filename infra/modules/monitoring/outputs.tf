# Values monitoring exposes to its caller.

output "alarm_topic_arn" {
  value = aws_sns_topic.alarms.arn
}
