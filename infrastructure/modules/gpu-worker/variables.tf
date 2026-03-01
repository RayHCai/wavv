# =============================================================================
# GPU Worker Module Variables
# =============================================================================

variable "environment" {
  description = "Environment name (staging, production)"
  type        = string
}

variable "aws_region" {
  description = "AWS region"
  type        = string
}

variable "instance_type" {
  description = "EC2 instance type for GPU worker"
  type        = string
  default     = "g4dn.xlarge"
}

variable "subnet_id" {
  description = "Subnet ID to launch the GPU instance in (public subnet)"
  type        = string
}

variable "vpc_id" {
  description = "VPC ID for security group"
  type        = string
}

variable "s3_bucket_arns" {
  description = "S3 bucket ARNs the GPU worker needs access to"
  type        = list(string)
  default     = []
}

variable "idle_timeout_minutes" {
  description = "Minutes of idle time before the GPU instance stops itself"
  type        = number
  default     = 10
}

variable "root_volume_size" {
  description = "Root EBS volume size in GB (needs space for Docker images + ML models)"
  type        = number
  default     = 100
}

variable "log_retention_days" {
  description = "CloudWatch log retention in days"
  type        = number
  default     = 7
}

variable "cicd_iam_usernames" {
  description = "IAM usernames (not ARNs) allowed to push Docker images to the ECR repository (e.g. CI/CD deploy users)"
  type        = list(string)
  default     = []
}
