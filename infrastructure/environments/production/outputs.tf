# =============================================================================
# Cluster
# =============================================================================

output "ecs_cluster_name" {
  description = "Name of the ECS cluster"
  value       = module.ecs_cluster.cluster_name
}

output "ecs_cluster_arn" {
  description = "ARN of the ECS cluster"
  value       = module.ecs_cluster.cluster_arn
}

# =============================================================================
# Orchestrator
# =============================================================================

output "orchestrator_ecr_url" {
  description = "ECR repository URL for orchestrator"
  value       = module.orchestrator.ecr_repository_url
}

output "orchestrator_service_name" {
  description = "ECS service name for orchestrator"
  value       = module.orchestrator.ecs_service_name
}

output "orchestrator_log_group" {
  description = "CloudWatch log group for orchestrator"
  value       = module.orchestrator.cloudwatch_log_group
}

# =============================================================================
# Worker
# =============================================================================

output "worker_ecr_url" {
  description = "ECR repository URL for worker"
  value       = module.worker.ecr_repository_url
}

output "worker_service_name" {
  description = "ECS service name for worker"
  value       = module.worker.ecs_service_name
}

output "worker_log_group" {
  description = "CloudWatch log group for worker"
  value       = module.worker.cloudwatch_log_group
}

# =============================================================================
# Queues
# =============================================================================

output "s3_events_queue_url" {
  value = module.queues.s3_events_queue_url
}

output "sharepoint_sync_queue_url" {
  value = module.queues.sharepoint_sync_queue_url
}

output "chat_message_queue_url" {
  value = module.queues.chat_message_queue_url
}

output "reembed_queue_url" {
  value = module.queues.reembed_queue_url
}

output "reprocess_queue_url" {
  value = module.queues.reprocess_queue_url
}

output "deletion_queue_url" {
  value = module.queues.deletion_queue_url
}

# =============================================================================
# Storage
# =============================================================================

output "uploads_bucket_name" {
  value = module.storage.uploads_bucket_name
}

# =============================================================================
# VPC
# =============================================================================

output "vpc_id" {
  description = "ID of the VPC"
  value       = module.vpc.vpc_id
}

output "public_subnet_ids" {
  description = "Public subnet IDs"
  value       = module.vpc.public_subnet_ids
}

output "private_subnet_ids" {
  description = "Private subnet IDs"
  value       = module.vpc.private_subnet_ids
}

# =============================================================================
# Networking
# =============================================================================

output "ecs_security_group_id" {
  value = module.networking.ecs_tasks_security_group_id
}

# =============================================================================
# DLQs
# =============================================================================

output "dlq_urls" {
  description = "Dead letter queue URLs for monitoring"
  value       = module.queues.dlq_urls
}
