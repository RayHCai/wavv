# =============================================================================
# General
# =============================================================================

variable "project_name" {
  description = "Project name"
  type        = string
  default     = "wavv"
}

variable "environment" {
  description = "Environment name"
  type        = string
  default     = "staging"
}

variable "aws_region" {
  description = "AWS region"
  type        = string
  default     = "us-east-2"
}

# =============================================================================
# VPC
# =============================================================================

variable "vpc_cidr" {
  description = "CIDR block for the VPC"
  type        = string
  default     = "10.0.0.0/16"
}

variable "az_count" {
  description = "Number of availability zones"
  type        = number
  default     = 2
}

variable "enable_nat_gateway" {
  description = "Enable NAT gateway for private subnets (~$32/month)"
  type        = bool
  default     = false # Disabled for staging to save costs
}

variable "enable_flow_logs" {
  description = "Enable VPC flow logs"
  type        = bool
  default     = false
}

variable "container_insights_enabled" {
  description = "Enable CloudWatch Container Insights"
  type        = bool
  default     = true
}

# =============================================================================
# Orchestrator Service
# =============================================================================

variable "orchestrator_task_cpu" {
  description = "CPU units for orchestrator"
  type        = number
  default     = 256
}

variable "orchestrator_task_memory" {
  description = "Memory (MB) for orchestrator"
  type        = number
  default     = 512
}

variable "orchestrator_desired_count" {
  description = "Desired task count for orchestrator"
  type        = number
  default     = 1
}

variable "orchestrator_min_capacity" {
  description = "Min autoscaling capacity for orchestrator"
  type        = number
  default     = 1
}

variable "orchestrator_max_capacity" {
  description = "Max autoscaling capacity for orchestrator"
  type        = number
  default     = 2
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
  default     = "core-api-staging"
}

variable "core_api_tax_bucket" {
  description = "S3 bucket name for tax documents (managed by core-api infra)"
  type        = string
  default     = "wavv-tax-bucket-staging"
}

# =============================================================================
# Logging
# =============================================================================

variable "staging_log_retention_days" {
  description = "CloudWatch log retention in days"
  type        = number
  default     = 7
}
