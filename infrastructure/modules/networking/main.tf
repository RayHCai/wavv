# =============================================================================
# Networking Module
# Manages security groups and VPC endpoints for ECS services
# =============================================================================
# Note: VPC and subnets are created outside Terraform (AWS console or separate config).
# This module references them via data sources and creates the overlay resources.

data "aws_vpc" "main" {
  id = var.vpc_id
}

# =============================================================================
# ECS Tasks Security Group (shared by all ECS services)
# =============================================================================

resource "aws_security_group" "ecs_tasks" {
  name        = "${var.project_name}-ecs-tasks-sg"
  description = "Shared security group for all ECS tasks"
  vpc_id      = data.aws_vpc.main.id

  egress {
    description = "Allow all outbound traffic"
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }

  tags = {
    Name = "${var.project_name}-ecs-tasks-sg"
  }
}

# Per-service ingress rules (health check ports)
resource "aws_security_group_rule" "service_ingress" {
  for_each = var.service_ports

  type              = "ingress"
  description       = "Health check port for ${each.key}"
  from_port         = each.value
  to_port           = each.value
  protocol          = "tcp"
  cidr_blocks       = [data.aws_vpc.main.cidr_block]
  security_group_id = aws_security_group.ecs_tasks.id
}

# =============================================================================
# VPC Endpoints Security Group
# =============================================================================

resource "aws_security_group" "vpc_endpoints" {
  count = var.enable_vpc_endpoints ? 1 : 0

  name        = "${var.project_name}-vpc-endpoints-sg"
  description = "Security group for VPC endpoints"
  vpc_id      = data.aws_vpc.main.id

  ingress {
    description     = "HTTPS from ECS tasks"
    from_port       = 443
    to_port         = 443
    protocol        = "tcp"
    security_groups = [aws_security_group.ecs_tasks.id]
  }

  tags = {
    Name = "${var.project_name}-vpc-endpoints-sg"
  }
}

# =============================================================================
# VPC Endpoints
# =============================================================================

resource "aws_vpc_endpoint" "sqs" {
  count = var.enable_vpc_endpoints ? 1 : 0

  vpc_id              = data.aws_vpc.main.id
  service_name        = "com.amazonaws.${var.aws_region}.sqs"
  vpc_endpoint_type   = "Interface"
  subnet_ids          = var.private_subnet_ids
  security_group_ids  = [aws_security_group.vpc_endpoints[0].id]
  private_dns_enabled = true

  tags = {
    Name = "${var.project_name}-sqs-endpoint"
  }
}
