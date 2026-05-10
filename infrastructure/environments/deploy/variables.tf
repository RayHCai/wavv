# =============================================================================
# General
# =============================================================================

variable "project_name" {
  description = "Project name"
  type        = string
}

variable "environment" {
  description = "Environment name (staging, production)"
  type        = string
}

variable "aws_region" {
  description = "AWS region"
  type        = string
}

# =============================================================================
# VPC
# =============================================================================

variable "vpc_cidr" {
  description = "CIDR block for the VPC"
  type        = string
}

variable "az_count" {
  description = "Number of availability zones"
  type        = number
}

variable "enable_nat_gateway" {
  description = "Enable NAT gateway for private subnets"
  type        = bool
}

variable "enable_flow_logs" {
  description = "Enable VPC flow logs"
  type        = bool
}

variable "container_insights_enabled" {
  description = "Enable CloudWatch Container Insights"
  type        = bool
}

# =============================================================================
# Orchestrator Service
# =============================================================================

variable "orchestrator_task_cpu" {
  description = "CPU units for orchestrator"
  type        = number
}

variable "orchestrator_task_memory" {
  description = "Memory (MB) for orchestrator"
  type        = number
}

variable "orchestrator_desired_count" {
  description = "Desired task count for orchestrator"
  type        = number
}

variable "orchestrator_min_capacity" {
  description = "Min autoscaling capacity for orchestrator"
  type        = number
}

variable "orchestrator_max_capacity" {
  description = "Max autoscaling capacity for orchestrator"
  type        = number
}

variable "orchestrator_secrets_manager_arn" {
  description = "Secrets Manager ARN for orchestrator"
  type        = string
}

# =============================================================================
# Application URLs
# =============================================================================

variable "core_api_base_url" {
  description = "Base URL for Core API"
  type        = string
}

variable "worker_service_base_url" {
  description = "Base URL for Worker Service"
  type        = string
}

# =============================================================================
# Storage
# =============================================================================

variable "s3_upload_bucket" {
  description = "S3 bucket name for uploads"
  type        = string
}

# =============================================================================
# Core API IAM
# =============================================================================

variable "core_api_iam_username" {
  description = "IAM username for the core-api service (must already exist)"
  type        = string
}

variable "core_api_tax_bucket" {
  description = "S3 bucket name for tax documents (managed by core-api infra)"
  type        = string
}

# =============================================================================
# GPU Worker
# =============================================================================

variable "cicd_iam_usernames" {
  description = "IAM usernames allowed to push Docker images to GPU worker ECR"
  type        = list(string)
  default     = []
}

# =============================================================================
# Logging
# =============================================================================

variable "log_retention_days" {
  description = "CloudWatch log retention in days"
  type        = number
}

# =============================================================================
# Alarm Notifications
# =============================================================================

variable "alarm_sns_topic_arn" {
  description = "SNS topic ARN for CloudWatch alarm notifications (leave empty to disable)"
  type        = string
  default     = ""
}
