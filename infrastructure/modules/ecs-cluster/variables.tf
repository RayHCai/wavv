variable "project_name" {
  description = "Project name used for resource naming"
  type        = string
}

variable "container_insights_enabled" {
  description = "Enable CloudWatch Container Insights"
  type        = bool
  default     = true
}
