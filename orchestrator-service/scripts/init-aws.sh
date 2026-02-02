#!/bin/bash
set -e

echo "Initializing LocalStack resources..."

# Create SQS queues
echo "Creating SQS queues..."
awslocal sqs create-queue --queue-name s3-events-queue
awslocal sqs create-queue --queue-name sharepoint-sync-queue
awslocal sqs create-queue --queue-name chat-message-queue
awslocal sqs create-queue --queue-name reembed-queue
awslocal sqs create-queue --queue-name reprocess-queue

# Create S3 bucket
echo "Creating S3 bucket..."
awslocal s3 mb s3://sharepoint-files-bucket

# List created resources
echo "Listing SQS queues..."
awslocal sqs list-queues

echo "Listing S3 buckets..."
awslocal s3 ls

echo "LocalStack initialization complete!"
