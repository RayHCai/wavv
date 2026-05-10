variable "services" {
  description = "Map of service name to cluster/service info for alarms"
  type = map(object({
    cluster_name = string
    service_name = string
  }))
}

variable "cpu_alarm_threshold" {
  description = "CPU utilization threshold for alarm"
  type        = number
  default     = 85
}

variable "memory_alarm_threshold" {
  description = "Memory utilization threshold for alarm"
  type        = number
  default     = 90
}

variable "alarm_sns_topic_arn" {
  description = "SNS topic ARN for alarm notifications (leave empty to disable)"
  type        = string
  default     = ""
}
