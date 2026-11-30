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
  value       = aws_sqs_queue.fifo["sharepoint_sync"].url
}

output "reembed_queue_url" {
  description = "URL of the reembed FIFO queue"
  value       = aws_sqs_queue.fifo["reembed"].url
}

output "reprocess_queue_url" {
  description = "URL of the reprocess FIFO queue"
  value       = aws_sqs_queue.fifo["reprocess"].url
}

output "deletion_queue_url" {
  description = "URL of the deletion FIFO queue"
  value       = aws_sqs_queue.fifo["deletion"].url
}

# =============================================================================
# All Queue ARNs (for IAM policies — includes both main + DLQ)
# =============================================================================

output "all_queue_arns" {
  description = "List of all SQS queue ARNs (main + DLQ)"
  value = concat(
    [aws_sqs_queue.s3_events.arn, aws_sqs_queue.s3_events_dlq.arn],
    [for k, _ in local.fifo_queues : aws_sqs_queue.fifo[k].arn],
    [for k, _ in local.fifo_queues : aws_sqs_queue.fifo_dlq[k].arn],
  )
}

# =============================================================================
# DLQ URLs (for monitoring / manual redriving)
# =============================================================================

output "dlq_urls" {
  description = "Map of DLQ names to URLs"
  value = merge(
    { s3_events = aws_sqs_queue.s3_events_dlq.url },
    { for k, _ in local.fifo_queues : k => aws_sqs_queue.fifo_dlq[k].url }
  )
}
