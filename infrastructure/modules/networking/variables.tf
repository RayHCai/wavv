variable "project_name" {
  description = "Project name used for resource naming"
  type        = string
}

variable "vpc_id" {
  description = "VPC ID where resources will be created"
  type        = string
}

variable "service_ports" {
  description = "Map of service name to container port for ingress rules"
  type        = map(number)
  default     = {}
}
