# =============================================================================
# GPU Worker Module Outputs
# =============================================================================

output "instance_id" {
  description = "EC2 instance ID of the GPU worker (spot instance)"
  value       = aws_spot_instance_request.gpu_worker.spot_instance_id
}

output "ecr_repository_url" {
  description = "ECR repository URL for GPU worker Docker images"
  value       = aws_ecr_repository.gpu_worker.repository_url
}

output "secrets_manager_arn" {
  description = "Secrets Manager ARN for GPU worker (populate values after apply)"
  value       = aws_secretsmanager_secret.gpu_worker.arn
}
