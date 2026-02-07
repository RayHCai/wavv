# =============================================================================
# General Configuration
# =============================================================================

variable "project_name" {
  description = "Name of the project"
  type        = string
  default     = "orchestrator-service"
}

variable "environment" {
  description = "Environment (development, staging, production)"
  type        = string
  default     = "production"
}

variable "aws_region" {
  description = "AWS region"
  type        = string
  default     = "us-east-2"
}

# =============================================================================
# Networking
# =============================================================================

variable "vpc_id" {
  description = "VPC ID where ECS tasks will run"
  type        = string
}

variable "private_subnet_ids" {
  description = "List of private subnet IDs for ECS tasks"
  type        = list(string)
}

variable "public_subnet_ids" {
  description = "List of public subnet IDs for ECS tasks (required for assign_public_ip)"
  type        = list(string)
}

# =============================================================================
# ECS Configuration
# =============================================================================

variable "ecs_cluster_name" {
  description = "Name of existing ECS cluster. Leave empty to create a new one"
  type        = string
  default     = ""
}

variable "task_cpu" {
  description = "CPU units for the ECS task (256, 512, 1024, 2048, 4096)"
  type        = number
  default     = 512
}

variable "task_memory" {
  description = "Memory (MB) for the ECS task"
  type        = number
  default     = 1024
}

variable "desired_count" {
  description = "Desired number of ECS tasks"
  type        = number
  default     = 1
}

variable "min_capacity" {
  description = "Minimum number of ECS tasks for autoscaling"
  type        = number
  default     = 1
}

variable "max_capacity" {
  description = "Maximum number of ECS tasks for autoscaling"
  type        = number
  default     = 5
}

# =============================================================================
# Container Configuration
# =============================================================================

variable "container_port" {
  description = "Port the container listens on"
  type        = number
  default     = 8000
}

variable "health_check_path" {
  description = "Health check endpoint path"
  type        = string
  default     = "/health"
}

variable "log_retention_days" {
  description = "CloudWatch log retention in days"
  type        = number
  default     = 30
}

# =============================================================================
# Application Configuration
# =============================================================================

variable "core_api_base_url" {
  description = "Base URL for the Core API"
  type        = string
}

variable "worker_service_base_url" {
  description = "Base URL for the Worker Service"
  type        = string
}

variable "s3_upload_bucket" {
  description = "S3 bucket for file uploads"
  type        = string
}

# =============================================================================
# SQS Configuration
# =============================================================================

variable "s3_event_sqs_queue_url" {
  description = "SQS queue URL for S3 events"
  type        = string
}

variable "sharepoint_sync_queue_url" {
  description = "SQS queue URL for SharePoint sync events"
  type        = string
}

variable "chat_message_queue_url" {
  description = "SQS queue URL for chat messages"
  type        = string
}

variable "reembed_queue_url" {
  description = "SQS queue URL for reembed events"
  type        = string
}

variable "reprocess_queue_url" {
  description = "SQS queue URL for reprocess events"
  type        = string
}

variable "deletion_queue_url" {
  description = "SQS queue URL for document deletion events"
  type        = string
}

# =============================================================================
# Feature Flags
# =============================================================================

variable "sqs_polling_enabled" {
  description = "Enable SQS polling for S3 events"
  type        = bool
  default     = true
}

variable "sharepoint_sync_queue_enabled" {
  description = "Enable SharePoint sync queue polling"
  type        = bool
  default     = false
}

variable "chat_message_queue_enabled" {
  description = "Enable chat message queue polling"
  type        = bool
  default     = false
}

variable "reembed_queue_enabled" {
  description = "Enable reembed queue polling"
  type        = bool
  default     = false
}

variable "reprocess_queue_enabled" {
  description = "Enable reprocess queue polling"
  type        = bool
  default     = false
}

variable "deletion_queue_enabled" {
  description = "Enable deletion queue polling"
  type        = bool
  default     = false
}

# =============================================================================
# Redis Configuration
# =============================================================================

variable "redis_host" {
  description = "Redis host for distributed locking and caching"
  type        = string
}

variable "redis_port" {
  description = "Redis port"
  type        = number
  default     = 6379
}

variable "redis_db" {
  description = "Redis database number for orchestrator (use different DB than Celery)"
  type        = number
  default     = 1
}

# =============================================================================
# Secrets
# =============================================================================

variable "secrets_manager_arn" {
  description = "ARN of the Secrets Manager secret containing API secrets"
  type        = string
}
