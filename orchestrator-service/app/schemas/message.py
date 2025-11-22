"""
Pydantic schemas for EventBridge events containing S3 payloads.
All S3 events are received via EventBridge -> SQS flow.
"""
from typing import Any, Dict, List, Optional

from pydantic import BaseModel, Field


class S3BucketInfo(BaseModel):
    """S3 bucket information."""

    name: str
    owner_identity: Optional[Dict[str, str]] = Field(None, alias='ownerIdentity')
    arn: Optional[str] = None

    class Config:
        populate_by_name = True


class S3ObjectInfo(BaseModel):
    """S3 object information."""

    key: str
    size: Optional[int] = None
    e_tag: Optional[str] = Field(None, alias='eTag')
    version_id: Optional[str] = Field(None, alias='versionId')
    sequencer: Optional[str] = None

    class Config:
        populate_by_name = True


class S3Info(BaseModel):
    """S3 event details."""

    s3_schema_version: str = Field(..., alias='s3SchemaVersion')
    configuration_id: Optional[str] = Field(None, alias='configurationId')
    bucket: S3BucketInfo
    object: S3ObjectInfo

    class Config:
        populate_by_name = True


class S3EventRecord(BaseModel):
    """Single S3 event record."""

    event_version: str = Field(..., alias='eventVersion')
    event_source: str = Field(..., alias='eventSource')
    aws_region: str = Field(..., alias='awsRegion')
    event_time: str = Field(..., alias='eventTime')
    event_name: str = Field(..., alias='eventName')
    user_identity: Optional[Dict[str, Any]] = Field(None, alias='userIdentity')
    request_parameters: Optional[Dict[str, Any]] = Field(
        None, alias='requestParameters'
    )
    response_elements: Optional[Dict[str, Any]] = Field(None, alias='responseElements')
    s3: S3Info

    class Config:
        populate_by_name = True


class S3Event(BaseModel):
    """
    S3 event notification schema.
    This is the payload nested within EventBridge events (in the 'detail' field).
    """

    Records: List[S3EventRecord] = Field(..., description='List of S3 event records')


class S3ProcessingResult(BaseModel):
    """Result of processing an S3 event."""

    success: bool
    event_name: str
    bucket: str
    key: str
    result: Optional[Dict[str, Any]] = None
    error: Optional[str] = None


class EventBridgeS3Detail(BaseModel):
    """
    EventBridge S3 event detail structure.

    This is the actual structure of S3 events sent via EventBridge.
    Unlike traditional S3 event notifications, EventBridge events don't have 'Records'.
    """

    version: str = Field(..., description='Event version')
    bucket: S3BucketInfo = Field(..., description='S3 bucket information')
    object: S3ObjectInfo = Field(..., description='S3 object information')
    request_id: str = Field(..., alias='request-id', description='Request ID')
    requester: str = Field(..., description='AWS account ID of requester')
    source_ip_address: str = Field(
        ..., alias='source-ip-address', description='Source IP address'
    )
    reason: str = Field(
        ..., description='Event reason (e.g., "PutObject", "CopyObject")'
    )

    class Config:
        populate_by_name = True


class EventBridgeEvent(BaseModel):
    """
    EventBridge event wrapper for S3 events.

    This is the schema for S3 events sent via EventBridge to SQS.
    The actual S3 event is nested in the 'detail' field.
    """

    version: str = Field(..., description='EventBridge event version')
    id: str = Field(..., description='Unique event ID')
    detail_type: str = Field(
        ...,
        alias='detail-type',
        description='Event detail type (e.g., "Object Created")',
    )
    source: str = Field(..., description='Event source (e.g., "aws.s3")')
    account: str = Field(..., description='AWS account ID')
    time: str = Field(..., description='Event timestamp')
    region: str = Field(..., description='AWS region')
    resources: List[str] = Field(..., description='List of resource ARNs')
    detail: EventBridgeS3Detail = Field(..., description='The actual S3 event payload')

    class Config:
        populate_by_name = True  # Allow both 'detail_type' and 'detail-type'
