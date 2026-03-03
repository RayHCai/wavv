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
  default     = "production"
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
  default     = "10.1.0.0/16"
}

variable "az_count" {
  description = "Number of availability zones"
  type        = number
  default     = 2
}

variable "enable_nat_gateway" {
  description = "Enable NAT gateway for private subnets"
  type        = bool
  default     = true
}

variable "enable_flow_logs" {
  description = "Enable VPC flow logs"
  type        = bool
  default     = true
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
  default     = 512
}

variable "orchestrator_task_memory" {
  description = "Memory (MB) for orchestrator"
  type        = number
  default     = 1024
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
  default     = 5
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
  default     = "core-api-production"
}

variable "core_api_tax_bucket" {
  description = "S3 bucket name for tax documents (managed by core-api infra)"
  type        = string
  default     = "wavv-tax-bucket-production"
}

# =============================================================================
# Logging
# =============================================================================

variable "production_log_retention_days" {
  description = "CloudWatch log retention in days"
  type        = number
  default     = 30
}
