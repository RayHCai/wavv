"""
Lambda function that checks Celery GPU queue depth in Redis
and publishes it as a CloudWatch metric for ASG scale-to-zero.

Deployed once per environment (staging/production) with different env vars.
Triggered every 1 minute by EventBridge.
"""

import os

import boto3
import redis


def handler(_event, _context):
    r = redis.from_url(os.environ['REDIS_URL'])
    env = os.environ['ENVIRONMENT']  # "staging" or "production"

    # Celery stores each queue as a Redis list
    depth = r.llen('gpu')

    cw = boto3.client('cloudwatch')
    cw.put_metric_data(
        Namespace='Wavv/Celery',
        MetricData=[
            {
                'MetricName': 'GpuQueueDepth',
                'Value': depth,
                'Unit': 'Count',
                'Dimensions': [{'Name': 'Environment', 'Value': env}],
            }
        ],
    )

    return {'environment': env, 'depth': depth}
