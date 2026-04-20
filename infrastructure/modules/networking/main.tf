# =============================================================================
# Networking Module
# Manages security groups for ECS services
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
