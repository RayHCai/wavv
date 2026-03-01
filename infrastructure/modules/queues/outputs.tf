# =============================================================================
# Main Queue URLs (for environment variables)
# =============================================================================

output "s3_events_queue_url" {
  description = "URL of the S3 events queue"
  value       = aws_sqs_queue.s3_events.url
}

output "s3_events_queue_arn" {
  description = "ARN of the S3 events queue"
  value       = aws_sqs_queue.s3_events.arn
}

output "sharepoint_sync_queue_url" {
  description = "URL of the SharePoint sync FIFO queue"
  value       = aws_sqs_queue.sharepoint_sync.url
}

output "chat_message_queue_url" {
  description = "URL of the chat message FIFO queue"
  value       = aws_sqs_queue.chat_message.url
}

output "reembed_queue_url" {
  description = "URL of the reembed FIFO queue"
  value       = aws_sqs_queue.reembed.url
}

output "reprocess_queue_url" {
  description = "URL of the reprocess FIFO queue"
  value       = aws_sqs_queue.reprocess.url
}

output "deletion_queue_url" {
  description = "URL of the deletion FIFO queue"
  value       = aws_sqs_queue.deletion.url
}

# =============================================================================
# All Queue ARNs (for IAM policies — includes both main + DLQ)
# =============================================================================

output "all_queue_arns" {
  description = "List of all SQS queue ARNs (main + DLQ)"
  value = [
    aws_sqs_queue.s3_events.arn,
    aws_sqs_queue.sharepoint_sync.arn,
    aws_sqs_queue.chat_message.arn,
    aws_sqs_queue.reembed.arn,
    aws_sqs_queue.reprocess.arn,
    aws_sqs_queue.deletion.arn,
    aws_sqs_queue.s3_events_dlq.arn,
    aws_sqs_queue.sharepoint_sync_dlq.arn,
    aws_sqs_queue.chat_message_dlq.arn,
    aws_sqs_queue.reembed_dlq.arn,
    aws_sqs_queue.reprocess_dlq.arn,
    aws_sqs_queue.deletion_dlq.arn,
  ]
}

# =============================================================================
# DLQ URLs (for monitoring / manual redriving)
# =============================================================================

output "dlq_urls" {
  description = "Map of DLQ names to URLs"
  value = {
    s3_events       = aws_sqs_queue.s3_events_dlq.url
    sharepoint_sync = aws_sqs_queue.sharepoint_sync_dlq.url
    chat_message    = aws_sqs_queue.chat_message_dlq.url
    reembed         = aws_sqs_queue.reembed_dlq.url
    reprocess       = aws_sqs_queue.reprocess_dlq.url
    deletion        = aws_sqs_queue.deletion_dlq.url
  }
}
