# =============================================================================
# Storage Module
# S3 buckets for file uploads
# =============================================================================

resource "aws_s3_bucket" "uploads" {
  bucket = var.upload_bucket_name

  tags = { Name = var.upload_bucket_name }
}

resource "aws_s3_bucket_versioning" "uploads" {
  bucket = aws_s3_bucket.uploads.id

  versioning_configuration {
    status = "Enabled"
  }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "uploads" {
  bucket = aws_s3_bucket.uploads.id

  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256"
    }
  }
}

resource "aws_s3_bucket_public_access_block" "uploads" {
  bucket = aws_s3_bucket.uploads.id

  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

# =============================================================================
# S3 Event Notifications to SQS (for S3 events queue)
# =============================================================================

resource "aws_sqs_queue_policy" "s3_events" {
  count     = var.enable_s3_notifications ? 1 : 0
  queue_url = var.s3_events_queue_url

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid       = "AllowS3SendMessage"
        Effect    = "Allow"
        Principal = { Service = "s3.amazonaws.com" }
        Action    = "sqs:SendMessage"
        Resource  = var.s3_events_queue_arn
        Condition = {
          ArnLike = {
            "aws:SourceArn" = aws_s3_bucket.uploads.arn
          }
        }
      }
    ]
  })
}

resource "aws_s3_bucket_notification" "uploads" {
  count  = var.enable_s3_notifications ? 1 : 0
  bucket = aws_s3_bucket.uploads.id

  depends_on = [aws_sqs_queue_policy.s3_events]

  queue {
    queue_arn     = var.s3_events_queue_arn
    events        = ["s3:ObjectCreated:*"]
    filter_prefix = var.s3_notification_prefix
  }
}
