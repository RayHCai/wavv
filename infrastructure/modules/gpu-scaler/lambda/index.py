"""
GPU Scaler Lambda Function

Triggered by EventBridge on a schedule. Checks the Celery Redis GPU queue
and starts the GPU EC2 instance if there is pending work.

The instance ID is read from SSM Parameter Store at runtime so that CI/CD
and Terraform can independently replace the instance without desync.
"""

import json
import logging
import os
from urllib.parse import urlparse

import boto3
import redis

logger = logging.getLogger()
logger.setLevel(logging.INFO)

# Environment variables (set by Terraform)
INSTANCE_ID_SSM_PARAM = os.environ["INSTANCE_ID_SSM_PARAM"]
SECRETS_MANAGER_ARN = os.environ["SECRETS_MANAGER_ARN"]
REDIS_SECRET_KEY = os.environ.get("REDIS_SECRET_KEY", "REDIS_HOST_URL")
CELERY_QUEUE_NAME = os.environ.get("CELERY_QUEUE_NAME", "gpu")
AWS_REGION = os.environ.get("AWS_REGION", "us-east-2")

# AWS clients
ec2 = boto3.client("ec2", region_name=AWS_REGION)
secrets_client = boto3.client("secretsmanager", region_name=AWS_REGION)
ssm_client = boto3.client("ssm", region_name=AWS_REGION)

# Cache for Redis connection info (persists across warm Lambda invocations)
_redis_url_cache = None


def get_gpu_instance_id():
    """Fetch the current GPU instance ID from SSM Parameter Store."""
    response = ssm_client.get_parameter(Name=INSTANCE_ID_SSM_PARAM)
    return response["Parameter"]["Value"]


def get_redis_url():
    """Fetch Redis URL from Secrets Manager (cached across invocations)."""
    global _redis_url_cache
    if _redis_url_cache is not None:
        return _redis_url_cache

    response = secrets_client.get_secret_value(SecretId=SECRETS_MANAGER_ARN)
    secret = json.loads(response["SecretString"])
    redis_url = secret.get(REDIS_SECRET_KEY) or secret.get("REDIS_HOST") or ""

    _redis_url_cache = redis_url
    return redis_url


def parse_redis_connection(url):
    """Parse a Redis URL or hostname into connection kwargs for redis-py."""
    if "://" in url:
        parsed = urlparse(url)
        return {
            "host": parsed.hostname or "localhost",
            "port": parsed.port or 6379,
            "password": parsed.password or None,
            "db": int(parsed.path.lstrip("/") or "0"),
            "ssl": parsed.scheme == "rediss",
            "socket_timeout": 5,
            "socket_connect_timeout": 5,
        }
    else:
        return {
            "host": url,
            "port": 6379,
            "db": 0,
            "socket_timeout": 5,
            "socket_connect_timeout": 5,
        }


def get_queue_length(redis_url):
    """Check the length of the Celery GPU queue in Redis."""
    conn_kwargs = parse_redis_connection(redis_url)
    r = redis.Redis(**conn_kwargs)
    try:
        length = r.llen(CELERY_QUEUE_NAME)
        return int(length)
    finally:
        r.close()


def get_instance_state(instance_id):
    """Get the current state of the GPU EC2 instance."""
    response = ec2.describe_instances(InstanceIds=[instance_id])
    reservations = response.get("Reservations", [])
    if not reservations or not reservations[0].get("Instances"):
        return "unknown"
    return reservations[0]["Instances"][0]["State"]["Name"]


def start_instance(instance_id):
    """Start the GPU EC2 instance."""
    ec2.start_instances(InstanceIds=[instance_id])
    logger.info("Started GPU instance %s", instance_id)


def handler(event, context):
    """Lambda handler — check queue and start instance if needed."""
    try:
        redis_url = get_redis_url()
        if not redis_url:
            logger.error("No Redis URL found in secret key '%s'", REDIS_SECRET_KEY)
            return {"action": "error", "reason": "no_redis_url"}

        instance_id = get_gpu_instance_id()
        queue_length = get_queue_length(redis_url)
        instance_state = get_instance_state(instance_id)

        logger.info(
            "Queue '%s' length: %d, Instance '%s' state: %s",
            CELERY_QUEUE_NAME,
            queue_length,
            instance_id,
            instance_state,
        )

        if queue_length > 0 and instance_state == "stopped":
            start_instance(instance_id)
            return {
                "action": "started",
                "queue_length": queue_length,
                "instance_id": instance_id,
            }

        return {
            "action": "none",
            "queue_length": queue_length,
            "instance_state": instance_state,
        }

    except Exception:
        logger.exception("GPU scaler error")
        raise
