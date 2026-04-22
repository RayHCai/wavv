# =============================================================================
# GPU Scaler Module Variables
# =============================================================================

variable "environment" {
  description = "Environment name (staging, production)"
  type        = string
}

variable "aws_region" {
  description = "AWS region"
  type        = string
}

variable "instance_id_ssm_param" {
  description = "SSM parameter name storing the current GPU instance ID"
  type        = string
}

variable "secrets_manager_arn" {
  description = "Secrets Manager ARN containing Redis connection info"
  type        = string
}

variable "redis_secret_key" {
  description = "Key name within the secret that holds the Redis URL"
  type        = string
  default     = "REDIS_HOST_URL"
}

variable "celery_queue_name" {
  description = "Name of the Celery queue to monitor in Redis"
  type        = string
  default     = "gpu"
}

variable "schedule_rate" {
  description = "EventBridge schedule rate for checking the queue"
  type        = string
  default     = "rate(2 minutes)"
}

variable "log_retention_days" {
  description = "CloudWatch log retention in days"
  type        = number
  default     = 7
}
