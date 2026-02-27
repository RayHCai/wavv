variable "upload_bucket_name" {
  description = "Name of the S3 bucket for file uploads"
  type        = string
}

variable "s3_events_queue_arn" {
  description = "ARN of the SQS queue for S3 event notifications. Empty to skip."
  type        = string
  default     = ""
}

variable "s3_notification_prefix" {
  description = "S3 key prefix filter for event notifications"
  type        = string
  default     = ""
}
