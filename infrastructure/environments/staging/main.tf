# =============================================================================
# Staging Environment
# Wires all modules together for the staging environment
# =============================================================================

terraform {
  required_version = ">= 1.0"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 5.0"
    }
  }
}

provider "aws" {
  region = var.aws_region

  default_tags {
    tags = {
      Project     = var.project_name
      Environment = var.environment
      ManagedBy   = "terraform"
    }
  }
}

# =============================================================================
# VPC
# =============================================================================

module "vpc" {
  source = "../../modules/vpc"

  project_name       = var.project_name
  environment        = var.environment
  vpc_cidr           = var.vpc_cidr
  az_count           = var.az_count
  enable_nat_gateway = var.enable_nat_gateway
  enable_flow_logs   = var.enable_flow_logs
}

# =============================================================================
# Networking (security groups, VPC endpoints)
# =============================================================================

module "networking" {
  source = "../../modules/networking"

  project_name       = var.project_name
  aws_region         = var.aws_region
  vpc_id             = module.vpc.vpc_id
  private_subnet_ids = module.vpc.private_subnet_ids

  service_ports = {
    orchestrator = 8000
  }
}

# =============================================================================
# ECS Cluster (shared)
# =============================================================================

module "ecs_cluster" {
  source = "../../modules/ecs-cluster"

  project_name               = "${var.project_name}-${var.environment}"
  container_insights_enabled = var.container_insights_enabled
}

# =============================================================================
# SQS Queues (shared)
# =============================================================================

module "queues" {
  source = "../../modules/queues"

  environment = var.environment
}

# =============================================================================
# S3 Storage (shared)
# =============================================================================

module "storage" {
  source = "../../modules/storage"

  upload_bucket_name      = var.s3_upload_bucket
  enable_s3_notifications = true
  s3_events_queue_arn     = module.queues.s3_events_queue_arn
  s3_events_queue_url     = module.queues.s3_events_queue_url
}

# =============================================================================
# Orchestrator Service
# =============================================================================

module "orchestrator" {
  source = "../../modules/ecs-service"

  service_name     = "orchestrator-service-${var.environment}"
  environment      = var.environment
  aws_region       = var.aws_region
  ecs_cluster_arn  = module.ecs_cluster.cluster_arn
  ecs_cluster_name = module.ecs_cluster.cluster_name

  # Task sizing
  task_cpu    = var.orchestrator_task_cpu
  task_memory = var.orchestrator_task_memory

  # Networking
  container_port    = 8000
  health_check_path = "/health"
  subnet_ids        = module.vpc.public_subnet_ids
  security_group_id = module.networking.ecs_tasks_security_group_id
  assign_public_ip  = true

  # Scaling
  desired_count = var.orchestrator_desired_count
  min_capacity  = var.orchestrator_min_capacity
  max_capacity  = var.orchestrator_max_capacity

  # Logging
  log_retention_days = var.staging_log_retention_days

  # IAM
  secrets_manager_arn = var.orchestrator_secrets_manager_arn
  sqs_queue_arns      = module.queues.all_queue_arns
  s3_bucket_arns      = [module.storage.uploads_bucket_arn]

  # Environment variables
  environment_variables = [
    { name = "ENVIRONMENT", value = var.environment },
    { name = "HOST", value = "0.0.0.0" },
    { name = "PORT", value = "8000" },
    { name = "AWS_REGION", value = var.aws_region },
    { name = "LOG_LEVEL", value = "INFO" },
    { name = "LOG_FORMAT", value = "json" },
    { name = "ENABLE_METRICS", value = "true" },
    { name = "CORE_API_BASE_URL", value = var.core_api_base_url },
    { name = "WORKER_SERVICE_BASE_URL", value = var.worker_service_base_url },
    { name = "S3_UPLOAD_BUCKET", value = var.s3_upload_bucket },
    { name = "S3_EVENTS_QUEUE_URL", value = module.queues.s3_events_queue_url },
    { name = "SQS_POLLING_ENABLED", value = "true" },
    { name = "SHAREPOINT_SYNC_QUEUE_URL", value = module.queues.sharepoint_sync_queue_url },
    { name = "SHAREPOINT_SYNC_QUEUE_ENABLED", value = "true" },
    { name = "CHAT_MESSAGE_QUEUE_URL", value = module.queues.chat_message_queue_url },
    { name = "CHAT_MESSAGE_QUEUE_ENABLED", value = "true" },
    { name = "REEMBED_QUEUE_URL", value = module.queues.reembed_queue_url },
    { name = "REEMBED_QUEUE_ENABLED", value = "true" },
    { name = "REPROCESS_QUEUE_URL", value = module.queues.reprocess_queue_url },
    { name = "REPROCESS_QUEUE_ENABLED", value = "true" },
    { name = "DELETION_QUEUE_URL", value = module.queues.deletion_queue_url },
    { name = "DELETION_QUEUE_ENABLED", value = "true" },
    { name = "REDIS_PORT", value = "6379" },
    { name = "REDIS_DB", value = "1" },
  ]

  secret_variables = [
    { name = "CORE_API_SERVICE_SECRET", valueFrom = "${var.orchestrator_secrets_manager_arn}:CORE_API_SERVICE_SECRET::" },
    { name = "WORKER_SERVICE_SECRET", valueFrom = "${var.orchestrator_secrets_manager_arn}:WORKER_SERVICE_SECRET::" },
    { name = "REDIS_URL", valueFrom = "${var.orchestrator_secrets_manager_arn}:REDIS_HOST_URL::" },
  ]
}

# =============================================================================
# GPU Worker (EC2 g4dn.xlarge for Celery GPU queue)
# =============================================================================

module "gpu_worker" {
  source = "../../modules/gpu-worker"

  environment        = var.environment
  aws_region         = var.aws_region
  instance_type      = "g4dn.xlarge"
  subnet_id          = module.vpc.public_subnet_ids[0]
  vpc_id             = module.vpc.vpc_id
  s3_bucket_arns     = [module.storage.uploads_bucket_arn]
  log_retention_days = var.staging_log_retention_days

  cicd_iam_usernames = ["deploy-staging"]
}

# =============================================================================
# GPU Scaler (EventBridge + Lambda — starts GPU instance when queue has work)
# =============================================================================

module "gpu_scaler" {
  source = "../../modules/gpu-scaler"

  environment         = var.environment
  aws_region          = var.aws_region
  gpu_instance_id     = module.gpu_worker.instance_id
  secrets_manager_arn = module.gpu_worker.secrets_manager_arn
  log_retention_days  = var.staging_log_retention_days
}

# =============================================================================
# Tax Bucket CORS Configuration
# Allows browser-based presigned URL uploads from frontend origins.
# Wildcard origin is safe here — the presigned URL itself provides auth.
# =============================================================================

resource "aws_s3_bucket_cors_configuration" "tax_bucket" {
  bucket = var.core_api_tax_bucket

  cors_rule {
    allowed_headers = ["*"]
    allowed_methods = ["GET", "PUT", "POST", "DELETE", "HEAD"]
    allowed_origins = ["*"]
    expose_headers  = ["ETag"]
    max_age_seconds = 3000
  }
}

# =============================================================================
# Core API IAM Permissions
# Grants core-api-staging the S3 access it needs to generate valid presigned
# URLs for the tax bucket. The IAM user is managed by core-api's own infra;
# we only attach the policy here.
# =============================================================================

resource "aws_iam_user_policy" "core_api_tax_bucket" {
  name = "core-api-staging-tax-bucket-access"
  user = var.core_api_iam_username

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid    = "TaxBucketAccess"
        Effect = "Allow"
        Action = [
          "s3:GetObject",
          "s3:PutObject",
          "s3:DeleteObject",
        ]
        Resource = "arn:aws:s3:::${var.core_api_tax_bucket}/*"
      },
      {
        Sid      = "TaxBucketList"
        Effect   = "Allow"
        Action   = "s3:ListBucket"
        Resource = "arn:aws:s3:::${var.core_api_tax_bucket}"
      },
    ]
  })
}

# =============================================================================
# Monitoring
# =============================================================================

module "monitoring" {
  source = "../../modules/monitoring"

  services = {
    orchestrator = {
      cluster_name = module.ecs_cluster.cluster_name
      service_name = module.orchestrator.ecs_service_name
    }
  }
}
