# =============================================================================
# GPU Worker Module
# EC2 GPU instance for Celery GPU queue processing (Docling/EasyOCR)
# =============================================================================

# -----------------------------------------------------------------------------
# AMI — Amazon Deep Learning AMI (Amazon Linux 2023) with NVIDIA drivers + Docker
# -----------------------------------------------------------------------------

data "aws_ami" "deep_learning" {
  most_recent = true
  owners      = ["amazon"]

  filter {
    name   = "name"
    values = ["Deep Learning OSS Nvidia Driver AMI GPU PyTorch * (Amazon Linux 2023) *"]
  }

  filter {
    name   = "architecture"
    values = ["x86_64"]
  }

  filter {
    name   = "state"
    values = ["available"]
  }
}

data "aws_caller_identity" "current" {}

locals {
  user_data_rendered = templatefile("${path.module}/scripts/user-data.sh", {
    aws_region           = var.aws_region
    environment          = var.environment
    ecr_repo_url         = aws_ecr_repository.gpu_worker.repository_url
    secrets_manager_arn  = aws_secretsmanager_secret.gpu_worker.arn
    log_group            = aws_cloudwatch_log_group.gpu_worker.name
    log_retention_days   = var.log_retention_days
    idle_timeout_minutes = var.idle_timeout_minutes
  })
}

# -----------------------------------------------------------------------------
# Secrets Manager — Shell for GPU worker secrets (values set manually or via CI)
# Keys: REDIS_HOST_URL, CELERY_BROKER_URL, CORE_API_BASE_URL,
#        CORE_API_SERVICE_SECRET, S3_UPLOAD_BUCKET, VOYAGE_AI_API_KEY,
#        WEAVIATE_URL, WEAVIATE_API_KEY
# -----------------------------------------------------------------------------

resource "aws_secretsmanager_secret" "gpu_worker" {
  name        = "gpu-worker-${var.environment}"
  description = "Secrets for GPU worker EC2 instance (Redis, API keys, etc.)"

  tags = {
    Name = "gpu-worker-${var.environment}"
  }
}

# -----------------------------------------------------------------------------
# ECR Repository — Dedicated repo for GPU worker Docker images
# -----------------------------------------------------------------------------

resource "aws_ecr_repository" "gpu_worker" {
  name                 = "gpu-worker-${var.environment}"
  image_tag_mutability = "MUTABLE"
  force_delete         = var.environment == "staging" ? true : false

  image_scanning_configuration {
    scan_on_push = true
  }

  tags = {
    Name = "gpu-worker-${var.environment}"
  }
}

resource "aws_ecr_lifecycle_policy" "gpu_worker" {
  repository = aws_ecr_repository.gpu_worker.name

  policy = jsonencode({
    rules = [
      {
        rulePriority = 1
        description  = "Keep last 5 images"
        selection = {
          tagStatus   = "any"
          countType   = "imageCountMoreThan"
          countNumber = 5
        }
        action = {
          type = "expire"
        }
      }
    ]
  })
}

# ECR push permissions for CI/CD IAM users (e.g. deploy-staging)
resource "aws_ecr_repository_policy" "gpu_worker_cicd_push" {
  count      = length(var.cicd_iam_usernames) > 0 ? 1 : 0
  repository = aws_ecr_repository.gpu_worker.name

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid    = "AllowCICDPush"
        Effect = "Allow"
        Principal = {
          AWS = [for u in var.cicd_iam_usernames : "arn:aws:iam::${data.aws_caller_identity.current.account_id}:user/${u}"]
        }
        Action = [
          "ecr:BatchCheckLayerAvailability",
          "ecr:InitiateLayerUpload",
          "ecr:UploadLayerPart",
          "ecr:CompleteLayerUpload",
          "ecr:PutImage",
          "ecr:BatchGetImage",
          "ecr:GetDownloadUrlForLayer"
        ]
      }
    ]
  })
}

# IAM policy for CI/CD users to manage GPU spot instances during deploys
resource "aws_iam_policy" "gpu_worker_cicd_deploy" {
  count = length(var.cicd_iam_usernames) > 0 ? 1 : 0
  name  = "gpu-worker-${var.environment}-cicd-deploy"

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid    = "SpotInstanceManagement"
        Effect = "Allow"
        Action = [
          "ec2:RequestSpotInstances",
          "ec2:CancelSpotInstanceRequests",
          "ec2:TerminateInstances",
          "ec2:DescribeSpotInstanceRequests",
          "ec2:DescribeInstances",
          "ec2:DescribeImages",
          "ec2:DescribeSubnets",
          "ec2:DescribeSecurityGroups",
          "ec2:CreateTags",
          "ec2:RunInstances"
        ]
        Resource = "*"
      },
      {
        Sid    = "PassGPUWorkerRole"
        Effect = "Allow"
        Action = "iam:PassRole"
        Resource = aws_iam_role.gpu_worker.arn
      },
      {
        Sid    = "SSMParameterWrite"
        Effect = "Allow"
        Action = [
          "ssm:PutParameter",
          "ssm:GetParameter"
        ]
        Resource = "arn:aws:ssm:${var.aws_region}:${data.aws_caller_identity.current.account_id}:parameter/${var.environment}/gpu-worker/*"
      },
      {
        Sid    = "SSMSendCommand"
        Effect = "Allow"
        Action = [
          "ssm:SendCommand",
          "ssm:GetCommandInvocation"
        ]
        Resource = [
          "arn:aws:ec2:${var.aws_region}:${data.aws_caller_identity.current.account_id}:instance/${aws_spot_instance_request.gpu_worker.spot_instance_id}",
          "arn:aws:ssm:${var.aws_region}::document/AWS-RunShellScript"
        ]
      },
      {
        Sid    = "S3DeployArtifactsRead"
        Effect = "Allow"
        Action = [
          "s3:GetObject"
        ]
        Resource = "${aws_s3_bucket.deploy_artifacts.arn}/*"
      }
    ]
  })
}

resource "aws_iam_user_policy_attachment" "gpu_worker_cicd_deploy" {
  count      = length(var.cicd_iam_usernames)
  user       = var.cicd_iam_usernames[count.index]
  policy_arn = aws_iam_policy.gpu_worker_cicd_deploy[0].arn
}

# -----------------------------------------------------------------------------
# Security Group — Egress-only (GPU worker initiates all connections)
# -----------------------------------------------------------------------------

resource "aws_security_group" "gpu_worker" {
  name        = "gpu-worker-${var.environment}-sg"
  description = "Security group for GPU worker EC2 instance"
  vpc_id      = var.vpc_id

  egress {
    description = "Allow all outbound (Redis, ECR, S3, Secrets Manager)"
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }

  tags = {
    Name = "gpu-worker-${var.environment}-sg"
  }
}

# -----------------------------------------------------------------------------
# IAM Role + Instance Profile
# -----------------------------------------------------------------------------

resource "aws_iam_role" "gpu_worker" {
  name = "gpu-worker-${var.environment}-role"

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Action = "sts:AssumeRole"
        Effect = "Allow"
        Principal = {
          Service = "ec2.amazonaws.com"
        }
      }
    ]
  })

  tags = {
    Name = "gpu-worker-${var.environment}-role"
  }
}

resource "aws_iam_instance_profile" "gpu_worker" {
  name = "gpu-worker-${var.environment}-profile"
  role = aws_iam_role.gpu_worker.name
}

# ECR pull permissions
resource "aws_iam_role_policy" "ecr_pull" {
  name = "ecr-pull"
  role = aws_iam_role.gpu_worker.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect = "Allow"
        Action = [
          "ecr:GetAuthorizationToken"
        ]
        Resource = "*"
      },
      {
        Effect = "Allow"
        Action = [
          "ecr:BatchCheckLayerAvailability",
          "ecr:GetDownloadUrlForLayer",
          "ecr:BatchGetImage"
        ]
        Resource = aws_ecr_repository.gpu_worker.arn
      }
    ]
  })
}

# S3 access (read/write documents)
resource "aws_iam_role_policy" "s3_access" {
  name = "s3-access"
  role = aws_iam_role.gpu_worker.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect = "Allow"
        Action = [
          "s3:GetObject",
          "s3:PutObject",
          "s3:DeleteObject",
          "s3:ListBucket"
        ]
        Resource = flatten([
          for arn in var.s3_bucket_arns : [arn, "${arn}/*"]
        ])
      }
    ]
  })
}

# Secrets Manager read
resource "aws_iam_role_policy" "secrets_read" {
  name = "secrets-read"
  role = aws_iam_role.gpu_worker.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect = "Allow"
        Action = [
          "secretsmanager:GetSecretValue"
        ]
        Resource = aws_secretsmanager_secret.gpu_worker.arn
      }
    ]
  })
}

# EC2 stop self (for idle shutdown)
# Uses tag condition so the policy stays valid even if the spot instance is
# replaced with a new instance ID (e.g. after capacity reclaim).
# The Name tag is guaranteed by the aws_ec2_tag.gpu_worker_name resource.
resource "aws_iam_role_policy" "ec2_stop_self" {
  name = "ec2-stop-self"
  role = aws_iam_role.gpu_worker.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect   = "Allow"
        Action   = ["ec2:StopInstances"]
        Resource = "arn:aws:ec2:${var.aws_region}:${data.aws_caller_identity.current.account_id}:instance/*"
        Condition = {
          StringEquals = {
            "aws:ResourceTag/Name" = "gpu-worker-${var.environment}"
          }
        }
      }
    ]
  })
}

# CloudWatch Logs
resource "aws_iam_role_policy" "cloudwatch_logs" {
  name = "cloudwatch-logs"
  role = aws_iam_role.gpu_worker.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect = "Allow"
        Action = [
          "logs:CreateLogStream",
          "logs:DescribeLogStreams",
          "logs:PutLogEvents"
        ]
        Resource = "${aws_cloudwatch_log_group.gpu_worker.arn}:*"
      }
    ]
  })
}

# SSM Session Manager (for debugging without SSH)
resource "aws_iam_role_policy_attachment" "ssm" {
  role       = aws_iam_role.gpu_worker.name
  policy_arn = "arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore"
}

# -----------------------------------------------------------------------------
# CloudWatch Log Group
# -----------------------------------------------------------------------------

resource "aws_cloudwatch_log_group" "gpu_worker" {
  name              = "/gpu-worker/${var.environment}"
  retention_in_days = var.log_retention_days

  tags = {
    Name = "gpu-worker-${var.environment}"
  }
}

# -----------------------------------------------------------------------------
# EC2 Spot Instance
# Uses a persistent Spot request so the instance can be stopped/started.
# If AWS reclaims capacity, the instance is stopped (not terminated) and
# Celery's task_acks_late + task_reject_on_worker_lost re-queues any in-flight work.
# Spot pricing for g4dn.xlarge is typically ~$0.16-0.20/hr vs $0.53/hr on-demand.
# -----------------------------------------------------------------------------

resource "aws_spot_instance_request" "gpu_worker" {
  ami                         = data.aws_ami.deep_learning.id
  instance_type               = var.instance_type
  subnet_id                   = var.subnet_id
  vpc_security_group_ids      = [aws_security_group.gpu_worker.id]
  iam_instance_profile        = aws_iam_instance_profile.gpu_worker.name
  associate_public_ip_address = true
  monitoring                  = true

  # Spot configuration
  spot_type                      = "persistent"
  instance_interruption_behavior = "stop"
  wait_for_fulfillment           = true

  # IMDSv2 required for security
  metadata_options {
    http_endpoint               = "enabled"
    http_tokens                 = "required"
    http_put_response_hop_limit = 2
  }

  root_block_device {
    volume_size           = var.root_volume_size
    volume_type           = "gp3"
    encrypted             = true
    delete_on_termination = true
  }

  # Instance will be stopped by idle monitor — prevent Terraform from fighting state
  lifecycle {
    ignore_changes = [
      ami,
    ]
  }

  user_data = local.user_data_rendered

  tags = {
    Name = "gpu-worker-${var.environment}"
  }
}

# SSM parameter for CI/CD to read ECR URL
resource "aws_ssm_parameter" "ecr_url" {
  name  = "/${var.environment}/gpu-worker/ecr-url"
  type  = "String"
  value = aws_ecr_repository.gpu_worker.repository_url

  tags = {
    Name = "gpu-worker-${var.environment}-ecr-url"
  }
}

# SSM parameters for CI/CD deploy workflow to create spot instances
resource "aws_ssm_parameter" "security_group_id" {
  name  = "/${var.environment}/gpu-worker/security-group-id"
  type  = "String"
  value = aws_security_group.gpu_worker.id

  tags = {
    Name = "gpu-worker-${var.environment}-security-group-id"
  }
}

resource "aws_ssm_parameter" "iam_profile" {
  name  = "/${var.environment}/gpu-worker/iam-profile"
  type  = "String"
  value = aws_iam_instance_profile.gpu_worker.name

  tags = {
    Name = "gpu-worker-${var.environment}-iam-profile"
  }
}

resource "aws_s3_bucket" "deploy_artifacts" {
  bucket = "wavv-gpu-worker-deploy-${var.environment}-${data.aws_caller_identity.current.account_id}"

  tags = {
    Name = "gpu-worker-${var.environment}-deploy-artifacts"
  }
}

resource "aws_s3_bucket_versioning" "deploy_artifacts" {
  bucket = aws_s3_bucket.deploy_artifacts.id
  versioning_configuration {
    status = "Enabled"
  }
}

resource "aws_s3_object" "user_data" {
  bucket  = aws_s3_bucket.deploy_artifacts.id
  key     = "user-data.b64"
  content = base64encode(local.user_data_rendered)

  tags = {
    Name = "gpu-worker-${var.environment}-user-data"
  }
}

# SSM pointer so CI/CD knows where to fetch user-data from
resource "aws_ssm_parameter" "user_data_bucket" {
  name  = "/${var.environment}/gpu-worker/user-data-bucket"
  type  = "String"
  value = aws_s3_bucket.deploy_artifacts.id

  tags = {
    Name = "gpu-worker-${var.environment}-user-data-bucket"
  }
}

# Tag the actual EC2 instance (spot request tags don't propagate to the instance)
# Required so the ec2-stop-self IAM condition (ec2:ResourceTag/Name) matches
resource "aws_ec2_tag" "gpu_worker_name" {
  resource_id = aws_spot_instance_request.gpu_worker.spot_instance_id
  key         = "Name"
  value       = "gpu-worker-${var.environment}"
}

resource "aws_ssm_parameter" "instance_id" {
  name  = "/${var.environment}/gpu-worker/instance-id"
  type  = "String"
  value = aws_spot_instance_request.gpu_worker.spot_instance_id

  tags = {
    Name = "gpu-worker-${var.environment}-instance-id"
  }
}
