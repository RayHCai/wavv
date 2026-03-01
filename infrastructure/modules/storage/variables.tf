variable "upload_bucket_name" {
  description = "Name of the S3 bucket for file uploads"
  type        = string
}

variable "enable_s3_notifications" {
  description = "Enable S3 event notifications to SQS."
  type        = bool
  default     = false
}

variable "s3_events_queue_arn" {
  description = "ARN of the SQS queue for S3 event notifications."
  type        = string
  default     = ""
}

variable "s3_events_queue_url" {
  description = "URL of the SQS queue for S3 event notifications."
  type        = string
  default     = ""
}

variable "s3_notification_prefix" {
  description = "S3 key prefix filter for event notifications"
  type        = string
  default     = ""
}
