# =============================================================================
# SQS Queues Module — All FIFO
# =============================================================================
#
# Best practices applied:
#   1. All queues are FIFO — guarantees exactly-once processing and ordering
#   2. Content-based deduplication — prevents duplicate messages within 5-min window
#   3. Dead letter queues (DLQ) — failed messages go to a DLQ after max retries
#      instead of being lost or blocking the queue
#   4. High throughput mode — enables batching for up to 3,000 msgs/sec
#   5. Visibility timeout — 6x the expected processing time (AWS recommendation)
#   6. 14-day retention on DLQs — gives you time to investigate failures
#
# FIFO queue naming requires the .fifo suffix.
# =============================================================================

# =============================================================================
# Dead Letter Queues (one per main queue)
# Messages land here after max_receive_count failed processing attempts.
# Monitor these — messages here mean something is broken.
# =============================================================================

resource "aws_sqs_queue" "s3_events_dlq" {
  name                        = "s3-event-${var.environment}-dlq.fifo"
  fifo_queue                  = true
  content_based_deduplication = true
  message_retention_seconds   = var.dlq_retention_seconds

  tags = { Name = "s3-event-${var.environment}-dlq" }
}

resource "aws_sqs_queue" "sharepoint_sync_dlq" {
  name                        = "sharepoint-sync-queue-${var.environment}-dlq.fifo"
  fifo_queue                  = true
  content_based_deduplication = true
  message_retention_seconds   = var.dlq_retention_seconds

  tags = { Name = "sharepoint-sync-queue-${var.environment}-dlq" }
}

resource "aws_sqs_queue" "chat_message_dlq" {
  name                        = "chat-message-${var.environment}-dlq.fifo"
  fifo_queue                  = true
  content_based_deduplication = true
  message_retention_seconds   = var.dlq_retention_seconds

  tags = { Name = "chat-message-${var.environment}-dlq" }
}

resource "aws_sqs_queue" "reembed_dlq" {
  name                        = "reembed-${var.environment}-dlq.fifo"
  fifo_queue                  = true
  content_based_deduplication = true
  message_retention_seconds   = var.dlq_retention_seconds

  tags = { Name = "reembed-${var.environment}-dlq" }
}

resource "aws_sqs_queue" "reprocess_dlq" {
  name                        = "reprocess-${var.environment}-dlq.fifo"
  fifo_queue                  = true
  content_based_deduplication = true
  message_retention_seconds   = var.dlq_retention_seconds

  tags = { Name = "reprocess-${var.environment}-dlq" }
}

resource "aws_sqs_queue" "deletion_dlq" {
  name                        = "delete-document-${var.environment}-dlq.fifo"
  fifo_queue                  = true
  content_based_deduplication = true
  message_retention_seconds   = var.dlq_retention_seconds

  tags = { Name = "delete-document-${var.environment}-dlq" }
}

# =============================================================================
# Main Queues
# =============================================================================

resource "aws_sqs_queue" "s3_events" {
  name                        = "s3-event-${var.environment}.fifo"
  fifo_queue                  = true
  content_based_deduplication = true
  fifo_throughput_limit       = "perMessageGroupId"
  deduplication_scope         = "messageGroup"
  visibility_timeout_seconds  = var.default_visibility_timeout
  message_retention_seconds   = var.default_retention_seconds
  receive_wait_time_seconds   = var.receive_wait_time_seconds

  redrive_policy = jsonencode({
    deadLetterTargetArn = aws_sqs_queue.s3_events_dlq.arn
    maxReceiveCount     = var.max_receive_count
  })

  tags = { Name = "s3-event-${var.environment}" }
}

resource "aws_sqs_queue" "sharepoint_sync" {
  name                        = "sharepoint-sync-queue-${var.environment}.fifo"
  fifo_queue                  = true
  content_based_deduplication = true
  fifo_throughput_limit       = "perMessageGroupId"
  deduplication_scope         = "messageGroup"
  visibility_timeout_seconds  = var.default_visibility_timeout
  message_retention_seconds   = var.default_retention_seconds
  receive_wait_time_seconds   = var.receive_wait_time_seconds

  redrive_policy = jsonencode({
    deadLetterTargetArn = aws_sqs_queue.sharepoint_sync_dlq.arn
    maxReceiveCount     = var.max_receive_count
  })

  tags = { Name = "sharepoint-sync-queue-${var.environment}" }
}

resource "aws_sqs_queue" "chat_message" {
  name                        = "chat-message-${var.environment}.fifo"
  fifo_queue                  = true
  content_based_deduplication = true
  fifo_throughput_limit       = "perMessageGroupId"
  deduplication_scope         = "messageGroup"
  visibility_timeout_seconds  = var.default_visibility_timeout
  message_retention_seconds   = var.default_retention_seconds
  receive_wait_time_seconds   = var.receive_wait_time_seconds

  redrive_policy = jsonencode({
    deadLetterTargetArn = aws_sqs_queue.chat_message_dlq.arn
    maxReceiveCount     = var.max_receive_count
  })

  tags = { Name = "chat-message-${var.environment}" }
}

resource "aws_sqs_queue" "reembed" {
  name                        = "reembed-${var.environment}.fifo"
  fifo_queue                  = true
  content_based_deduplication = true
  fifo_throughput_limit       = "perMessageGroupId"
  deduplication_scope         = "messageGroup"
  visibility_timeout_seconds  = var.default_visibility_timeout
  message_retention_seconds   = var.default_retention_seconds
  receive_wait_time_seconds   = var.receive_wait_time_seconds

  redrive_policy = jsonencode({
    deadLetterTargetArn = aws_sqs_queue.reembed_dlq.arn
    maxReceiveCount     = var.max_receive_count
  })

  tags = { Name = "reembed-${var.environment}" }
}

resource "aws_sqs_queue" "reprocess" {
  name                        = "reprocess-${var.environment}.fifo"
  fifo_queue                  = true
  content_based_deduplication = true
  fifo_throughput_limit       = "perMessageGroupId"
  deduplication_scope         = "messageGroup"
  visibility_timeout_seconds  = var.default_visibility_timeout
  message_retention_seconds   = var.default_retention_seconds
  receive_wait_time_seconds   = var.receive_wait_time_seconds

  redrive_policy = jsonencode({
    deadLetterTargetArn = aws_sqs_queue.reprocess_dlq.arn
    maxReceiveCount     = var.max_receive_count
  })

  tags = { Name = "reprocess-${var.environment}" }
}

resource "aws_sqs_queue" "deletion" {
  name                        = "delete-document-${var.environment}.fifo"
  fifo_queue                  = true
  content_based_deduplication = true
  fifo_throughput_limit       = "perMessageGroupId"
  deduplication_scope         = "messageGroup"
  visibility_timeout_seconds  = var.default_visibility_timeout
  message_retention_seconds   = var.default_retention_seconds
  receive_wait_time_seconds   = var.receive_wait_time_seconds

  redrive_policy = jsonencode({
    deadLetterTargetArn = aws_sqs_queue.deletion_dlq.arn
    maxReceiveCount     = var.max_receive_count
  })

  tags = { Name = "delete-document-${var.environment}" }
}

# =============================================================================
# Redrive Allow Policies
# Tells each DLQ which source queue is allowed to send it failed messages.
# =============================================================================

resource "aws_sqs_queue_redrive_allow_policy" "s3_events_dlq" {
  queue_url = aws_sqs_queue.s3_events_dlq.id

  redrive_allow_policy = jsonencode({
    redrivePermission = "byQueue"
    sourceQueueArns   = [aws_sqs_queue.s3_events.arn]
  })
}

resource "aws_sqs_queue_redrive_allow_policy" "sharepoint_sync_dlq" {
  queue_url = aws_sqs_queue.sharepoint_sync_dlq.id

  redrive_allow_policy = jsonencode({
    redrivePermission = "byQueue"
    sourceQueueArns   = [aws_sqs_queue.sharepoint_sync.arn]
  })
}

resource "aws_sqs_queue_redrive_allow_policy" "chat_message_dlq" {
  queue_url = aws_sqs_queue.chat_message_dlq.id

  redrive_allow_policy = jsonencode({
    redrivePermission = "byQueue"
    sourceQueueArns   = [aws_sqs_queue.chat_message.arn]
  })
}

resource "aws_sqs_queue_redrive_allow_policy" "reembed_dlq" {
  queue_url = aws_sqs_queue.reembed_dlq.id

  redrive_allow_policy = jsonencode({
    redrivePermission = "byQueue"
    sourceQueueArns   = [aws_sqs_queue.reembed.arn]
  })
}

resource "aws_sqs_queue_redrive_allow_policy" "reprocess_dlq" {
  queue_url = aws_sqs_queue.reprocess_dlq.id

  redrive_allow_policy = jsonencode({
    redrivePermission = "byQueue"
    sourceQueueArns   = [aws_sqs_queue.reprocess.arn]
  })
}

resource "aws_sqs_queue_redrive_allow_policy" "deletion_dlq" {
  queue_url = aws_sqs_queue.deletion_dlq.id

  redrive_allow_policy = jsonencode({
    redrivePermission = "byQueue"
    sourceQueueArns   = [aws_sqs_queue.deletion.arn]
  })
}

# =============================================================================
# CloudWatch Alarms — Alert when messages land in any DLQ
# =============================================================================

resource "aws_cloudwatch_metric_alarm" "dlq_not_empty" {
  for_each = {
    s3_events        = aws_sqs_queue.s3_events_dlq.name
    sharepoint_sync  = aws_sqs_queue.sharepoint_sync_dlq.name
    chat_message     = aws_sqs_queue.chat_message_dlq.name
    reembed          = aws_sqs_queue.reembed_dlq.name
    reprocess        = aws_sqs_queue.reprocess_dlq.name
    deletion         = aws_sqs_queue.deletion_dlq.name
  }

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

resource "aws_ssm_parameter" "sharepoint_sync_url" {
  name  = "/${var.environment}/queues/sharepoint-sync-url"
  type  = "String"
  value = aws_sqs_queue.sharepoint_sync.url

  tags = { Name = "sharepoint-sync-queue-url" }
}

resource "aws_ssm_parameter" "chat_message_url" {
  name  = "/${var.environment}/queues/chat-message-url"
  type  = "String"
  value = aws_sqs_queue.chat_message.url

  tags = { Name = "chat-message-queue-url" }
}

resource "aws_ssm_parameter" "reembed_url" {
  name  = "/${var.environment}/queues/reembed-url"
  type  = "String"
  value = aws_sqs_queue.reembed.url

  tags = { Name = "reembed-queue-url" }
}

resource "aws_ssm_parameter" "reprocess_url" {
  name  = "/${var.environment}/queues/reprocess-url"
  type  = "String"
  value = aws_sqs_queue.reprocess.url

  tags = { Name = "reprocess-queue-url" }
}

resource "aws_ssm_parameter" "deletion_url" {
  name  = "/${var.environment}/queues/deletion-url"
  type  = "String"
  value = aws_sqs_queue.deletion.url

  tags = { Name = "deletion-queue-url" }
}
