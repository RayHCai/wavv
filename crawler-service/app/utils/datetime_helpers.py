"""Shared datetime utilities for the crawler service."""

from datetime import UTC, datetime


def ensure_utc_aware(dt: datetime) -> datetime:
    """Ensure a datetime has UTC tzinfo; attach it if naive."""
    if dt.tzinfo is None:
        return dt.replace(tzinfo=UTC)
    return dt


def now_utc_iso() -> str:
    """Return the current UTC time as an ISO 8601 string."""
    return datetime.now(tz=UTC).isoformat()
