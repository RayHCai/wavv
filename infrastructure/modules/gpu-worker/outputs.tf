# =============================================================================
# GPU Worker Module Outputs
# =============================================================================

output "instance_id" {
  description = "EC2 instance ID of the GPU worker (spot instance)"
  value       = aws_spot_instance_request.gpu_worker.spot_instance_id
}

output "spot_request_id" {
  description = "Spot instance request ID"
  value       = aws_spot_instance_request.gpu_worker.id
}

output "security_group_id" {
  description = "Security group ID for the GPU worker"
  value       = aws_security_group.gpu_worker.id
}

output "ecr_repository_url" {
  description = "ECR repository URL for GPU worker Docker images"
  value       = aws_ecr_repository.gpu_worker.repository_url
}

output "instance_profile_arn" {
  description = "IAM instance profile ARN"
  value       = aws_iam_instance_profile.gpu_worker.arn
}

output "secrets_manager_arn" {
  description = "Secrets Manager ARN for GPU worker (populate values after apply)"
  value       = aws_secretsmanager_secret.gpu_worker.arn
}

output "secrets_manager_name" {
  description = "Secrets Manager secret name"
  value       = aws_secretsmanager_secret.gpu_worker.name
}
