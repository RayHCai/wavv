#!/bin/bash
set -euo pipefail

# =============================================================================
# GPU Worker EC2 — User Data Bootstrap Script
# Runs on first boot. Sets up systemd services for per-boot execution.
# =============================================================================

AWS_REGION="${aws_region}"
ENVIRONMENT="${environment}"
ECR_REPO_URL="${ecr_repo_url}"
SECRETS_ARN="${secrets_manager_arn}"
LOG_GROUP="${log_group}"
LOG_RETENTION_DAYS="${log_retention_days}"
IDLE_TIMEOUT_MINUTES="${idle_timeout_minutes}"

# -----------------------------------------------------------------------------
# Install dependencies
# -----------------------------------------------------------------------------

dnf install -y jq amazon-cloudwatch-agent

# Install redis-cli for idle monitor queue checks
# amazon-linux-extras is AL2 only; AL2023 uses dnf with the redis6 package
dnf install -y redis6 2>/dev/null || yum install -y redis6 2>/dev/null || yum install -y redis 2>/dev/null || true

# Ensure Docker is running and enabled
systemctl enable docker
systemctl start docker

# Ensure NVIDIA Container Toolkit is configured
nvidia-ctk runtime configure --runtime=docker || true
systemctl restart docker

# -----------------------------------------------------------------------------
# Create the GPU worker startup script (runs on every boot)
# -----------------------------------------------------------------------------

cat > /opt/gpu-worker-start.sh << 'WORKER_SCRIPT'
#!/bin/bash
set -euo pipefail

exec >> /var/log/gpu-worker.log 2>&1
echo "$(date -u '+%Y-%m-%dT%H:%M:%SZ') Starting GPU worker..."

AWS_REGION="__AWS_REGION__"
ECR_REPO_URL="__ECR_REPO_URL__"
SECRETS_ARN="__SECRETS_ARN__"

# Get IMDSv2 token
TOKEN=$(curl -s -X PUT "http://169.254.169.254/latest/api/token" \
  -H "X-aws-ec2-metadata-token-ttl-seconds: 300")

INSTANCE_ID=$(curl -s -H "X-aws-ec2-metadata-token: $TOKEN" \
  http://169.254.169.254/latest/meta-data/instance-id)

echo "Instance: $INSTANCE_ID Region: $AWS_REGION"

# Fetch secrets from Secrets Manager
SECRETS=$(aws secretsmanager get-secret-value \
  --secret-id "$SECRETS_ARN" \
  --region "$AWS_REGION" \
  --query 'SecretString' \
  --output text)

REDIS_HOST=$(echo "$SECRETS" | jq -r '.REDIS_HOST_URL // .REDIS_HOST // empty')
CELERY_BROKER_URL=$(echo "$SECRETS" | jq -r '.CELERY_BROKER_URL // empty')
CORE_API_BASE_URL=$(echo "$SECRETS" | jq -r '.CORE_API_BASE_URL // empty')
CORE_API_SERVICE_SECRET=$(echo "$SECRETS" | jq -r '.CORE_API_SERVICE_SECRET // empty')
VOYAGE_AI_API_KEY=$(echo "$SECRETS" | jq -r '.VOYAGE_AI_API_KEY // empty')
S3_UPLOAD_BUCKET=$(echo "$SECRETS" | jq -r '.S3_UPLOAD_BUCKET // empty')
WEAVIATE_URL=$(echo "$SECRETS" | jq -r '.WEAVIATE_URL // empty')
WEAVIATE_API_KEY=$(echo "$SECRETS" | jq -r '.WEAVIATE_API_KEY // empty')

# Build Celery broker URL if not explicitly set
if [ -z "$CELERY_BROKER_URL" ] && [ -n "$REDIS_HOST" ]; then
  CELERY_BROKER_URL="redis://$REDIS_HOST:6379/0"
fi

echo "Redis: $REDIS_HOST"
echo "Celery broker configured"

# Login to ECR
aws ecr get-login-password --region "$AWS_REGION" | \
  docker login --username AWS --password-stdin "$ECR_REPO_URL"

# Stop existing container if running (from previous boot)
docker rm -f gpu-worker 2>/dev/null || true

# Clean up old Docker images/layers to prevent disk full errors
docker system prune -af --volumes 2>/dev/null || true

# Pull latest GPU worker image
docker pull "$ECR_REPO_URL:latest"

# Start GPU worker container
docker run -d \
  --name gpu-worker \
  --gpus all \
  --restart unless-stopped \
  --log-driver awslogs \
  --log-opt awslogs-region="$AWS_REGION" \
  --log-opt awslogs-group="__LOG_GROUP__" \
  --log-opt awslogs-stream="$INSTANCE_ID/gpu-worker" \
  --log-opt awslogs-create-group=true \
  -e ENVIRONMENT="__ENVIRONMENT__" \
  -e CELERY_BROKER_URL="$CELERY_BROKER_URL" \
  -e CELERY_RESULT_BACKEND="$CELERY_BROKER_URL" \
  -e CELERY_TASK_TRACK_STARTED=True \
  -e CELERY_TASK_TIME_LIMIT=3600 \
  -e CELERY_TASK_SOFT_TIME_LIMIT=3300 \
  -e CELERY_WORKER_PREFETCH_MULTIPLIER=1 \
  -e CELERY_WORKER_MAX_TASKS_PER_CHILD=10 \
  -e AWS_REGION="$AWS_REGION" \
  -e AWS_DEFAULT_REGION="$AWS_REGION" \
  -e S3_UPLOAD_BUCKET="$S3_UPLOAD_BUCKET" \
  -e CORE_API_BASE_URL="$CORE_API_BASE_URL" \
  -e CORE_API_SERVICE_SECRET="$CORE_API_SERVICE_SECRET" \
  -e VOYAGE_AI_API_KEY="$VOYAGE_AI_API_KEY" \
  -e WEAVIATE_URL="$WEAVIATE_URL" \
  -e WEAVIATE_API_KEY="$WEAVIATE_API_KEY" \
  "$ECR_REPO_URL:latest" \
  celery -A app.services.celery_app worker \
    --loglevel=info \
    --concurrency=1 \
    -Q gpu \
    -n "gpu-worker@$INSTANCE_ID"

echo "$(date -u '+%Y-%m-%dT%H:%M:%SZ') GPU worker container started"
WORKER_SCRIPT

# Replace template placeholders in the worker script
sed -i "s|__AWS_REGION__|$AWS_REGION|g" /opt/gpu-worker-start.sh
sed -i "s|__ECR_REPO_URL__|$ECR_REPO_URL|g" /opt/gpu-worker-start.sh
sed -i "s|__SECRETS_ARN__|$SECRETS_ARN|g" /opt/gpu-worker-start.sh
sed -i "s|__LOG_GROUP__|$LOG_GROUP|g" /opt/gpu-worker-start.sh
sed -i "s|__ENVIRONMENT__|$ENVIRONMENT|g" /opt/gpu-worker-start.sh
chmod +x /opt/gpu-worker-start.sh

# -----------------------------------------------------------------------------
# Create the idle monitor script
# -----------------------------------------------------------------------------

cat > /opt/idle-monitor.sh << 'IDLE_SCRIPT'
#!/bin/bash
# No set -e: we want the loop to keep running even if individual commands fail
set -uo pipefail

exec >> /var/log/idle-monitor.log 2>&1
echo "$(date -u '+%Y-%m-%dT%H:%M:%SZ') Idle monitor started (timeout: __IDLE_TIMEOUT__ min)"

AWS_REGION="__AWS_REGION__"
SECRETS_ARN="__SECRETS_ARN__"
IDLE_THRESHOLD="__IDLE_TIMEOUT__"

# Persist IDLE_COUNT across restarts so a transient crash does not reset the counter
IDLE_COUNT_FILE="/tmp/idle_monitor_count"
IDLE_COUNT=$(cat "$IDLE_COUNT_FILE" 2>/dev/null | tr -cd '0-9' || true)
IDLE_COUNT="$${IDLE_COUNT:-0}"

# Fetch Redis connection from secrets
SECRETS=$(aws secretsmanager get-secret-value \
  --secret-id "$SECRETS_ARN" \
  --region "$AWS_REGION" \
  --query 'SecretString' \
  --output text)

# Fall back to CELERY_BROKER_URL so the monitor works regardless of which key is populated
REDIS_HOST=$(echo "$SECRETS" | jq -r '.REDIS_HOST_URL // .REDIS_HOST // .CELERY_BROKER_URL // empty')

# Parse Redis URL to extract host, port, password
# Handles: redis://user:password@host:port/db  (Railway, Upstash, etc.)
#          redis://:password@host:port/db       (no username)
#          redis://host:port/db                 (no auth)
#          plain hostname
REDIS_CLI_ARGS=""
if echo "$REDIS_HOST" | grep -q "://"; then
  PARSED_HOST=$(echo "$REDIS_HOST" | sed -E 's|rediss?://([^@]*@)?([^:/]+).*|\2|')
  PARSED_PORT=$(echo "$REDIS_HOST" | sed -E 's|.*:([0-9]+)(/.*)?$|\1|')
  [ -z "$PARSED_PORT" ] || [ "$PARSED_PORT" = "$REDIS_HOST" ] && PARSED_PORT="6379"
  # Extract password: strip scheme + optional "user:" prefix, take everything up to @
  # Works for redis://:pass@host  AND  redis://user:pass@host
  PARSED_PASS=$(echo "$REDIS_HOST" | sed -E 's|rediss?://([^:@]*:)?([^@]*)@.*|\2|')
  REDIS_CLI_ARGS="-h $PARSED_HOST -p $PARSED_PORT"
  [ -n "$PARSED_PASS" ] && [ "$PARSED_PASS" != "$REDIS_HOST" ] && REDIS_CLI_ARGS="$REDIS_CLI_ARGS -a $PARSED_PASS --no-auth-warning"
  # Use TLS if rediss://
  echo "$REDIS_HOST" | grep -q "^rediss://" && REDIS_CLI_ARGS="$REDIS_CLI_ARGS --tls"
else
  REDIS_CLI_ARGS="-h $REDIS_HOST -p 6379"
fi

# Wait for the worker to be ready before monitoring
sleep 120

while true; do
  # --raw ensures plain integer output regardless of redis-cli version / terminal mode.
  # If redis-cli fails for any reason (no connection, bad auth, missing binary),
  # fall back to -1 so the idle counter stays at zero rather than crashing.
  REDIS_CMD=$(command -v redis6-cli 2>/dev/null || command -v redis-cli 2>/dev/null || echo "redis-cli")
  QUEUE_LEN=$($REDIS_CMD --raw $REDIS_CLI_ARGS LLEN gpu 2>/dev/null || echo "-1")

  # Ensure we have a clean integer (strip any stray whitespace or type prefixes)
  QUEUE_LEN=$(echo "$QUEUE_LEN" | tr -cd '0-9\-' | head -c 20)
  QUEUE_LEN="$${QUEUE_LEN:-"-1"}"

  # Check GPU utilization
  GPU_UTIL=$(nvidia-smi --query-gpu=utilization.gpu --format=csv,noheader,nounits 2>/dev/null || echo "0")
  GPU_UTIL=$(echo "$GPU_UTIL" | tr -cd '0-9' | head -c 10)
  GPU_UTIL="$${GPU_UTIL:-0}"

  if [ "$QUEUE_LEN" -eq -1 ]; then
    echo "$(date -u '+%Y-%m-%dT%H:%M:%SZ') WARN: redis-cli failed to connect (queue check skipped, idle counter not incrementing)"
  elif [ "$QUEUE_LEN" -eq 0 ] && [ "$GPU_UTIL" -le 5 ]; then
    IDLE_COUNT=$((IDLE_COUNT + 1))
    echo "$IDLE_COUNT" > "$IDLE_COUNT_FILE"
    echo "$(date -u '+%Y-%m-%dT%H:%M:%SZ') Idle: $IDLE_COUNT/$IDLE_THRESHOLD (queue=$QUEUE_LEN, gpu=$GPU_UTIL%)"
  else
    if [ "$IDLE_COUNT" -gt 0 ]; then
      echo "$(date -u '+%Y-%m-%dT%H:%M:%SZ') Activity detected, resetting idle counter (queue=$QUEUE_LEN, gpu=$GPU_UTIL%)"
    fi
    IDLE_COUNT=0
    echo "0" > "$IDLE_COUNT_FILE"
  fi

  if [ "$IDLE_COUNT" -ge "$IDLE_THRESHOLD" ]; then
    echo "$(date -u '+%Y-%m-%dT%H:%M:%SZ') Idle threshold reached. Stopping instance..."

    # Gracefully stop the Celery worker
    docker stop gpu-worker --time 60 2>/dev/null || true

    # Get instance ID via IMDSv2
    TOKEN=$(curl -s -X PUT "http://169.254.169.254/latest/api/token" \
      -H "X-aws-ec2-metadata-token-ttl-seconds: 60")
    INSTANCE_ID=$(curl -s -H "X-aws-ec2-metadata-token: $TOKEN" \
      http://169.254.169.254/latest/meta-data/instance-id)

    # Stop the instance
    aws ec2 stop-instances --instance-ids "$INSTANCE_ID" --region "$AWS_REGION"
    echo "$(date -u '+%Y-%m-%dT%H:%M:%SZ') Stop command sent. Shutting down."
    exit 0
  fi

  sleep 60
done
IDLE_SCRIPT

sed -i "s|__AWS_REGION__|$AWS_REGION|g" /opt/idle-monitor.sh
sed -i "s|__SECRETS_ARN__|$SECRETS_ARN|g" /opt/idle-monitor.sh
sed -i "s|__IDLE_TIMEOUT__|$IDLE_TIMEOUT_MINUTES|g" /opt/idle-monitor.sh
chmod +x /opt/idle-monitor.sh

# -----------------------------------------------------------------------------
# Configure and start CloudWatch Agent to ship local log files
# -----------------------------------------------------------------------------

mkdir -p /opt/aws/amazon-cloudwatch-agent/etc

cat > /opt/aws/amazon-cloudwatch-agent/etc/amazon-cloudwatch-agent.json << EOF
{
  "logs": {
    "logs_collected": {
      "files": {
        "collect_list": [
          {
            "file_path": "/var/log/gpu-worker.log",
            "log_group_name": "$LOG_GROUP",
            "log_stream_name": "{instance_id}/gpu-worker-bootstrap",
            "retention_in_days": $LOG_RETENTION_DAYS
          },
          {
            "file_path": "/var/log/idle-monitor.log",
            "log_group_name": "$LOG_GROUP",
            "log_stream_name": "{instance_id}/idle-monitor",
            "retention_in_days": $LOG_RETENTION_DAYS
          }
        ]
      }
    }
  }
}
EOF

/opt/aws/amazon-cloudwatch-agent/bin/amazon-cloudwatch-agent-ctl \
  -a fetch-config \
  -m ec2 \
  -c file:/opt/aws/amazon-cloudwatch-agent/etc/amazon-cloudwatch-agent.json \
  -s

# -----------------------------------------------------------------------------
# Systemd service: GPU Worker (runs on every boot)
# -----------------------------------------------------------------------------

cat > /etc/systemd/system/gpu-worker.service << 'EOF'
[Unit]
Description=GPU Worker Celery Container
After=docker.service network-online.target
Requires=docker.service
Wants=network-online.target

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/opt/gpu-worker-start.sh
ExecStop=/usr/bin/docker stop gpu-worker --time 60
TimeoutStartSec=600
StandardOutput=journal
StandardError=journal

[Install]
WantedBy=multi-user.target
EOF

# -----------------------------------------------------------------------------
# Systemd service: Idle Monitor (runs on every boot, after worker)
# -----------------------------------------------------------------------------

cat > /etc/systemd/system/gpu-idle-monitor.service << 'EOF'
[Unit]
Description=GPU Worker Idle Monitor
After=gpu-worker.service
Requires=gpu-worker.service

[Service]
Type=simple
ExecStart=/opt/idle-monitor.sh
Restart=on-failure
RestartSec=30
StandardOutput=journal
StandardError=journal

[Install]
WantedBy=multi-user.target
EOF

# Enable and start services
systemctl daemon-reload
systemctl enable gpu-worker.service
systemctl enable gpu-idle-monitor.service
systemctl start gpu-worker.service
systemctl start gpu-idle-monitor.service

echo "$(date -u '+%Y-%m-%dT%H:%M:%SZ') GPU worker setup complete"
