output "ecs_tasks_security_group_id" {
  description = "ID of the shared ECS tasks security group"
  value       = aws_security_group.ecs_tasks.id
}

output "vpc_endpoints_security_group_id" {
  description = "ID of the VPC endpoints security group"
  value       = var.enable_vpc_endpoints ? aws_security_group.vpc_endpoints[0].id : null
}

output "sqs_vpc_endpoint_id" {
  description = "ID of the SQS VPC endpoint"
  value       = var.enable_vpc_endpoints ? aws_vpc_endpoint.sqs[0].id : null
}

output "vpc_cidr_block" {
  description = "CIDR block of the VPC"
  value       = data.aws_vpc.main.cidr_block
}
