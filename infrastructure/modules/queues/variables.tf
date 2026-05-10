variable "environment" {
  description = "Environment name (staging, production)"
  type        = string
}

variable "default_visibility_timeout" {
  description = "How long a message is hidden after a consumer picks it up (seconds). Set to 6x your expected processing time per AWS best practices."
  type        = number
  default     = 300 # 5 minutes — assumes ~50s average processing time
}

variable "default_retention_seconds" {
  description = "How long unprocessed messages stay in the queue before being deleted (seconds)"
  type        = number
  default     = 345600 # 4 days
}

variable "dlq_retention_seconds" {
  description = "How long failed messages stay in the DLQ. Set longer than main queue so you have time to investigate."
  type        = number
  default     = 1209600 # 14 days (maximum)
}

variable "max_receive_count" {
  description = "Number of times a message can be received before being sent to the DLQ. Lower = fail faster. Higher = more retries."
  type        = number
  default     = 3
}

variable "receive_wait_time_seconds" {
  description = "Long polling wait time. 20s is max and most cost-efficient — reduces empty receives and API calls."
  type        = number
  default     = 20
}

variable "alarm_sns_topic_arn" {
  description = "SNS topic ARN for DLQ alarm notifications (leave empty to disable)"
  type        = string
  default     = ""
}
