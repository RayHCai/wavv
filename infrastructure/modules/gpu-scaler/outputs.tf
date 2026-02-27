# =============================================================================
# GPU Scaler Module Outputs
# =============================================================================

output "lambda_function_arn" {
  description = "ARN of the GPU scaler Lambda function"
  value       = aws_lambda_function.gpu_scaler.arn
}

output "lambda_function_name" {
  description = "Name of the GPU scaler Lambda function"
  value       = aws_lambda_function.gpu_scaler.function_name
}

output "eventbridge_rule_arn" {
  description = "ARN of the EventBridge schedule rule"
  value       = aws_cloudwatch_event_rule.gpu_scaler.arn
}
