# =============================================================================
# GPU Scaler Module
# EventBridge + Lambda to start the GPU EC2 instance when work is queued
# =============================================================================

data "aws_caller_identity" "current" {}

# -----------------------------------------------------------------------------
# Lambda Build — Package function code with redis dependency
# -----------------------------------------------------------------------------

resource "null_resource" "lambda_build" {
  triggers = {
    source_hash       = filesha256("${path.module}/lambda/index.py")
    requirements_hash = filesha256("${path.module}/lambda/requirements.txt")
  }

  provisioner "local-exec" {
    interpreter = ["bash", "-c"]
    command = <<-EOT
      set -e
      cd "${path.module}/lambda"
      rm -rf package
      mkdir -p package
      python -m pip install -r requirements.txt -t package/ --quiet
      cp index.py package/
    EOT
  }
}

data "archive_file" "lambda" {
  depends_on  = [null_resource.lambda_build]
  type        = "zip"
  source_dir  = "${path.module}/lambda/package"
  output_path = "${path.module}/lambda/function.zip"
}

# -----------------------------------------------------------------------------
# IAM Role for Lambda
# -----------------------------------------------------------------------------

resource "aws_iam_role" "gpu_scaler" {
  name = "gpu-scaler-${var.environment}-role"

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Action = "sts:AssumeRole"
        Effect = "Allow"
        Principal = {
          Service = "lambda.amazonaws.com"
        }
      }
    ]
  })

  tags = {
    Name = "gpu-scaler-${var.environment}-role"
  }
}

# CloudWatch Logs for Lambda
resource "aws_iam_role_policy" "lambda_logs" {
  name = "cloudwatch-logs"
  role = aws_iam_role.gpu_scaler.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect = "Allow"
        Action = [
          "logs:CreateLogGroup",
          "logs:CreateLogStream",
          "logs:PutLogEvents"
        ]
        Resource = "${aws_cloudwatch_log_group.gpu_scaler.arn}:*"
      }
    ]
  })
}

# EC2 start + describe for the GPU instance (tag-based so instance replacement is safe)
resource "aws_iam_role_policy" "ec2_control" {
  name = "ec2-control"
  role = aws_iam_role.gpu_scaler.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect   = "Allow"
        Action   = ["ec2:StartInstances"]
        Resource = "arn:aws:ec2:${var.aws_region}:${data.aws_caller_identity.current.account_id}:instance/*"
        Condition = {
          StringEquals = {
            "aws:ResourceTag/Name" = "gpu-worker-${var.environment}"
          }
        }
      },
      {
        Effect   = "Allow"
        Action   = ["ec2:DescribeInstances"]
        Resource = "*"
      }
    ]
  })
}

# SSM read for GPU instance ID lookup
resource "aws_iam_role_policy" "ssm_read" {
  name = "ssm-read"
  role = aws_iam_role.gpu_scaler.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect   = "Allow"
        Action   = ["ssm:GetParameter"]
        Resource = "arn:aws:ssm:${var.aws_region}:${data.aws_caller_identity.current.account_id}:parameter${var.instance_id_ssm_param}"
      }
    ]
  })
}

# Secrets Manager read (for Redis URL)
resource "aws_iam_role_policy" "secrets_read" {
  name = "secrets-read"
  role = aws_iam_role.gpu_scaler.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect   = "Allow"
        Action   = ["secretsmanager:GetSecretValue"]
        Resource = var.secrets_manager_arn
      }
    ]
  })
}

# -----------------------------------------------------------------------------
# CloudWatch Log Group for Lambda
# -----------------------------------------------------------------------------

resource "aws_cloudwatch_log_group" "gpu_scaler" {
  name              = "/aws/lambda/gpu-scaler-${var.environment}"
  retention_in_days = var.log_retention_days

  tags = {
    Name = "gpu-scaler-${var.environment}"
  }
}

# -----------------------------------------------------------------------------
# Lambda Function
# -----------------------------------------------------------------------------

resource "aws_lambda_function" "gpu_scaler" {
  function_name = "gpu-scaler-${var.environment}"
  role          = aws_iam_role.gpu_scaler.arn
  handler       = "index.handler"
  runtime       = "python3.12"
  timeout       = 30
  memory_size   = 128

  filename         = data.archive_file.lambda.output_path
  source_code_hash = data.archive_file.lambda.output_base64sha256

  environment {
    variables = {
      INSTANCE_ID_SSM_PARAM = var.instance_id_ssm_param
      SECRETS_MANAGER_ARN   = var.secrets_manager_arn
      REDIS_SECRET_KEY      = var.redis_secret_key
      CELERY_QUEUE_NAME     = var.celery_queue_name
      AWS_REGION_NAME       = var.aws_region
    }
  }

  depends_on = [
    aws_cloudwatch_log_group.gpu_scaler,
  ]

  tags = {
    Name = "gpu-scaler-${var.environment}"
  }
}

# -----------------------------------------------------------------------------
# EventBridge Rule — Schedule
# -----------------------------------------------------------------------------

resource "aws_cloudwatch_event_rule" "gpu_scaler" {
  name                = "gpu-scaler-${var.environment}"
  description         = "Check GPU queue and start EC2 instance if work is pending"
  schedule_expression = var.schedule_rate

  tags = {
    Name = "gpu-scaler-${var.environment}"
  }
}

resource "aws_cloudwatch_event_target" "gpu_scaler" {
  rule = aws_cloudwatch_event_rule.gpu_scaler.name
  arn  = aws_lambda_function.gpu_scaler.arn
}

resource "aws_lambda_permission" "eventbridge" {
  statement_id  = "AllowEventBridgeInvoke"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.gpu_scaler.function_name
  principal     = "events.amazonaws.com"
  source_arn    = aws_cloudwatch_event_rule.gpu_scaler.arn
}
