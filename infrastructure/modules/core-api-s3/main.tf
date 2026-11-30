# =============================================================================
# Core API S3 Module
# Tax bucket CORS configuration and IAM policy for presigned URL uploads.
# Wildcard CORS origin is safe here — the presigned URL itself provides auth.
# =============================================================================

resource "aws_s3_bucket_cors_configuration" "tax_bucket" {
  bucket = var.tax_bucket_name

  cors_rule {
    allowed_headers = ["*"]
    allowed_methods = ["GET", "PUT", "POST", "DELETE", "HEAD"]
    allowed_origins = ["*"]
    expose_headers  = ["ETag"]
    max_age_seconds = 3000
  }
}

resource "aws_iam_user_policy" "core_api_tax_bucket" {
  name = "core-api-${var.environment}-tax-bucket-access"
  user = var.iam_username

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
        Resource = "arn:aws:s3:::${var.tax_bucket_name}/*"
      },
      {
        Sid      = "TaxBucketList"
        Effect   = "Allow"
        Action   = "s3:ListBucket"
        Resource = "arn:aws:s3:::${var.tax_bucket_name}"
      },
    ]
  })
}
