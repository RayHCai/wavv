# =============================================================================
# SQS Queues Module
# =============================================================================
#
# Best practices applied:
#   1. FIFO queues — guarantees exactly-once processing and ordering
#      (s3_events is standard because S3 notifications don't support FIFO)
#   2. Content-based deduplication — prevents duplicate messages within 5-min window
#   3. Dead letter queues (DLQ) — failed messages go to a DLQ after max retries
#      instead of being lost or blocking the queue
#   4. High throughput mode — enables batching for up to 3,000 msgs/sec
#   5. Visibility timeout — 6x the expected processing time (AWS recommendation)
#   6. 14-day retention on DLQs — gives you time to investigate failures
#
# FIFO queue naming requires the .fifo suffix.
# =============================================================================

locals {
  fifo_queues = {
    sharepoint_sync = {
      queue_name = "sharepoint-sync-queue"
      ssm_key    = "sharepoint-sync"
    }
    reembed = {
      queue_name = "reembed"
      ssm_key    = "reembed"
    }
    reprocess = {
      queue_name = "reprocess"
      ssm_key    = "reprocess"
    }
    deletion = {
      queue_name = "delete-document"
      ssm_key    = "deletion"
    }
  }
}

# =============================================================================
# S3 Events Queue (standard — S3 notifications don't support FIFO)
# =============================================================================

resource "aws_sqs_queue" "s3_events_dlq" {
  name                      = "s3-event-${var.environment}-dlq"
  message_retention_seconds = var.dlq_retention_seconds

  tags = { Name = "s3-event-${var.environment}-dlq" }
}

resource "aws_sqs_queue" "s3_events" {
  name                       = "s3-event-${var.environment}"
  visibility_timeout_seconds = var.default_visibility_timeout
  message_retention_seconds  = var.default_retention_seconds
  receive_wait_time_seconds  = var.receive_wait_time_seconds

  redrive_policy = jsonencode({
    deadLetterTargetArn = aws_sqs_queue.s3_events_dlq.arn
    maxReceiveCount     = var.max_receive_count
  })

  tags = { Name = "s3-event-${var.environment}" }
}

resource "aws_sqs_queue_redrive_allow_policy" "s3_events_dlq" {
  queue_url = aws_sqs_queue.s3_events_dlq.id

  redrive_allow_policy = jsonencode({
    redrivePermission = "byQueue"
    sourceQueueArns   = [aws_sqs_queue.s3_events.arn]
  })
}

# =============================================================================
# FIFO Queues (one DLQ + one main queue per entry)
# Messages land in the DLQ after max_receive_count failed processing attempts.
# Monitor DLQs — messages here mean something is broken.
# =============================================================================

resource "aws_sqs_queue" "fifo_dlq" {
  for_each = local.fifo_queues

  name                        = "${each.value.queue_name}-${var.environment}-dlq.fifo"
  fifo_queue                  = true
  content_based_deduplication = true
  message_retention_seconds   = var.dlq_retention_seconds

  tags = { Name = "${each.value.queue_name}-${var.environment}-dlq" }
}

resource "aws_sqs_queue" "fifo" {
  for_each = local.fifo_queues

  name                        = "${each.value.queue_name}-${var.environment}.fifo"
  fifo_queue                  = true
  content_based_deduplication = true
  fifo_throughput_limit       = "perMessageGroupId"
  deduplication_scope         = "messageGroup"
  visibility_timeout_seconds  = var.default_visibility_timeout
  message_retention_seconds   = var.default_retention_seconds
  receive_wait_time_seconds   = var.receive_wait_time_seconds

  redrive_policy = jsonencode({
    deadLetterTargetArn = aws_sqs_queue.fifo_dlq[each.key].arn
    maxReceiveCount     = var.max_receive_count
  })

  tags = { Name = "${each.value.queue_name}-${var.environment}" }
}

# =============================================================================
# Redrive Allow Policies
# Tells each DLQ which source queue is allowed to send it failed messages.
# =============================================================================

resource "aws_sqs_queue_redrive_allow_policy" "fifo_dlq" {
  for_each = local.fifo_queues

  queue_url = aws_sqs_queue.fifo_dlq[each.key].id

  redrive_allow_policy = jsonencode({
    redrivePermission = "byQueue"
    sourceQueueArns   = [aws_sqs_queue.fifo[each.key].arn]
  })
}

# =============================================================================
# CloudWatch Alarms — Alert when messages land in any DLQ
# =============================================================================

resource "aws_cloudwatch_metric_alarm" "dlq_not_empty" {
  for_each = merge(
    { s3_events = aws_sqs_queue.s3_events_dlq.name },
    { for k, v in local.fifo_queues : k => aws_sqs_queue.fifo_dlq[k].name }
  )

  alarm_name          = "${each.value}-not-empty"
  comparison_operator = "GreaterThanThreshold"
  evaluation_periods  = 1
  metric_name         = "ApproximateNumberOfMessagesVisible"
  namespace           = "AWS/SQS"
  period              = 60
  statistic           = "Sum"
  threshold           = 0
  alarm_description   = "Messages in DLQ ${each.value} — failed processing detected"
  treat_missing_data  = "notBreaching"

  dimensions = {
    QueueName = each.value
  }

  tags = { Name = "${each.key}-dlq-alarm" }
}

# =============================================================================
# SSM Parameters — Queue URLs published for external services (e.g. core-api)
# Services outside ECS (Railway, Lambda, etc.) read these to get queue URLs
# without hardcoding them.
#
# Usage:
#   aws ssm get-parameter --name "/staging/queues/s3-events-url" --query "Parameter.Value" --output text
# =============================================================================

resource "aws_ssm_parameter" "s3_events_url" {
  name  = "/${var.environment}/queues/s3-events-url"
  type  = "String"
  value = aws_sqs_queue.s3_events.url

  tags = { Name = "s3-events-queue-url" }
}

resource "aws_ssm_parameter" "fifo_url" {
  for_each = local.fifo_queues

  name  = "/${var.environment}/queues/${each.value.ssm_key}-url"
  type  = "String"
  value = aws_sqs_queue.fifo[each.key].url

  tags = { Name = "${each.value.ssm_key}-queue-url" }
}

# =============================================================================
# State Migrations — moved blocks to avoid destroy+recreate
# =============================================================================

moved {
  from = aws_sqs_queue.sharepoint_sync_dlq
  to   = aws_sqs_queue.fifo_dlq["sharepoint_sync"]
}

moved {
  from = aws_sqs_queue.reembed_dlq
  to   = aws_sqs_queue.fifo_dlq["reembed"]
}

moved {
  from = aws_sqs_queue.reprocess_dlq
  to   = aws_sqs_queue.fifo_dlq["reprocess"]
}

moved {
  from = aws_sqs_queue.deletion_dlq
  to   = aws_sqs_queue.fifo_dlq["deletion"]
}

moved {
  from = aws_sqs_queue.sharepoint_sync
  to   = aws_sqs_queue.fifo["sharepoint_sync"]
}

moved {
  from = aws_sqs_queue.reembed
  to   = aws_sqs_queue.fifo["reembed"]
}

moved {
  from = aws_sqs_queue.reprocess
  to   = aws_sqs_queue.fifo["reprocess"]
}

moved {
  from = aws_sqs_queue.deletion
  to   = aws_sqs_queue.fifo["deletion"]
}

moved {
  from = aws_sqs_queue_redrive_allow_policy.sharepoint_sync_dlq
  to   = aws_sqs_queue_redrive_allow_policy.fifo_dlq["sharepoint_sync"]
}

moved {
  from = aws_sqs_queue_redrive_allow_policy.reembed_dlq
  to   = aws_sqs_queue_redrive_allow_policy.fifo_dlq["reembed"]
}

moved {
  from = aws_sqs_queue_redrive_allow_policy.reprocess_dlq
  to   = aws_sqs_queue_redrive_allow_policy.fifo_dlq["reprocess"]
}

moved {
  from = aws_sqs_queue_redrive_allow_policy.deletion_dlq
  to   = aws_sqs_queue_redrive_allow_policy.fifo_dlq["deletion"]
}

moved {
  from = aws_ssm_parameter.sharepoint_sync_url
  to   = aws_ssm_parameter.fifo_url["sharepoint_sync"]
}

moved {
  from = aws_ssm_parameter.reembed_url
  to   = aws_ssm_parameter.fifo_url["reembed"]
}

moved {
  from = aws_ssm_parameter.reprocess_url
  to   = aws_ssm_parameter.fifo_url["reprocess"]
}

moved {
  from = aws_ssm_parameter.deletion_url
  to   = aws_ssm_parameter.fifo_url["deletion"]
}
