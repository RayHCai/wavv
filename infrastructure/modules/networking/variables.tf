variable "project_name" {
  description = "Project name used for resource naming"
  type        = string
}

variable "aws_region" {
  description = "AWS region"
  type        = string
}

variable "vpc_id" {
  description = "VPC ID where resources will be created"
  type        = string
}

variable "private_subnet_ids" {
  description = "List of private subnet IDs"
  type        = list(string)
}

variable "service_ports" {
  description = "Map of service name to container port for ingress rules"
  type        = map(number)
  default     = {}
}

variable "enable_vpc_endpoints" {
  description = "Enable VPC endpoints for private subnet access to AWS services (~$14/month per endpoint)"
  type        = bool
  default     = false
}
