# =============================================================================
# General
# =============================================================================

variable "service_name" {
  description = "Name of the service (e.g., orchestrator-service, worker-service)"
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
# ECS Cluster
# =============================================================================

variable "ecs_cluster_arn" {
  description = "ARN of the ECS cluster"
  type        = string
}

variable "ecs_cluster_name" {
  description = "Name of the ECS cluster"
  type        = string
}

# =============================================================================
# Task Configuration
# =============================================================================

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

variable "container_port" {
  description = "Port the container listens on"
  type        = number
}

variable "health_check_path" {
  description = "Health check endpoint path"
  type        = string
  default     = "/health"
}

variable "health_check_start_period" {
  description = "Seconds to wait before starting health checks"
  type        = number
  default     = 40
}

# =============================================================================
# Networking
# =============================================================================

variable "subnet_ids" {
  description = "Subnet IDs for the ECS service"
  type        = list(string)
}

variable "security_group_id" {
  description = "Security group ID for the ECS tasks"
  type        = string
}

variable "assign_public_ip" {
  description = "Whether to assign a public IP to tasks"
  type        = bool
  default     = true
}

# =============================================================================
# Scaling
# =============================================================================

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

variable "cpu_scaling_target" {
  description = "Target CPU utilization percentage for autoscaling"
  type        = number
  default     = 70
}

variable "memory_scaling_target" {
  description = "Target memory utilization percentage for autoscaling"
  type        = number
  default     = 80
}

# =============================================================================
# Logging
# =============================================================================

variable "log_retention_days" {
  description = "CloudWatch log retention in days"
  type        = number
  default     = 30
}

# =============================================================================
# IAM / Secrets
# =============================================================================

variable "secrets_manager_arn" {
  description = "ARN of the Secrets Manager secret. Empty string to skip."
  type        = string
  default     = ""
}

variable "sqs_queue_arns" {
  description = "List of SQS queue ARNs the service can access"
  type        = list(string)
  default     = []
}

variable "s3_bucket_arns" {
  description = "List of S3 bucket ARNs the service can access"
  type        = list(string)
  default     = []
}

# =============================================================================
# Container Environment
# =============================================================================

variable "environment_variables" {
  description = "List of environment variable maps ({name, value}) for the container"
  type = list(object({
    name  = string
    value = string
  }))
  default = []
}

variable "secret_variables" {
  description = "List of secret variable maps ({name, valueFrom}) for the container"
  type = list(object({
    name      = string
    valueFrom = string
  }))
  default = []
}
