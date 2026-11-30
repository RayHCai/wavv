variable "environment" {
  description = "Environment name (staging, production)"
  type        = string
}

variable "tax_bucket_name" {
  description = "S3 bucket name for tax documents"
  type        = string
}

variable "iam_username" {
  description = "IAM username for the core-api service"
  type        = string
}
