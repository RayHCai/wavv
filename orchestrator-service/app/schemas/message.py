"""
Pydantic schemas for S3 event notifications received via SQS.
S3 bucket notifications are sent directly to SQS (native S3 -> SQS).
"""

from typing import Any

from pydantic import BaseModel, Field


class S3BucketInfo(BaseModel):
    """S3 bucket information."""

    name: str
    owner_identity: dict[str, str] | None = Field(None, alias='ownerIdentity')
    arn: str | None = None

    class Config:
        populate_by_name = True


class S3ObjectInfo(BaseModel):
    """S3 object information."""

    key: str
    size: int | None = None
    e_tag: str | None = Field(None, alias='eTag')
    version_id: str | None = Field(None, alias='versionId')
    sequencer: str | None = None

    class Config:
        populate_by_name = True


class S3Info(BaseModel):
    """S3 event details."""

    s3_schema_version: str = Field(..., alias='s3SchemaVersion')
    configuration_id: str | None = Field(None, alias='configurationId')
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
    user_identity: dict[str, Any] | None = Field(None, alias='userIdentity')
    request_parameters: dict[str, Any] | None = Field(None, alias='requestParameters')
    response_elements: dict[str, Any] | None = Field(None, alias='responseElements')
    s3: S3Info

    class Config:
        populate_by_name = True


class S3Event(BaseModel):
    """S3 event notification schema (native S3 -> SQS format)."""

    Records: list[S3EventRecord] = Field(..., description='List of S3 event records')
