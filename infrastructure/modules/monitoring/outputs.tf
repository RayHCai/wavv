output "cpu_alarm_arns" {
  description = "ARNs of CPU high alarms"
  value       = { for k, v in aws_cloudwatch_metric_alarm.cpu_high : k => v.arn }
}

output "memory_alarm_arns" {
  description = "ARNs of memory high alarms"
  value       = { for k, v in aws_cloudwatch_metric_alarm.memory_high : k => v.arn }
}
