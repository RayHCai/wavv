# =============================================================================
# GPU Scaler Module Outputs
# =============================================================================

output "lambda_function_name" {
  description = "Name of the GPU scaler Lambda function"
  value       = aws_lambda_function.gpu_scaler.function_name
}
