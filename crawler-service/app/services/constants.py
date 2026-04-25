"""Shared constants for crawler services."""

from datetime import timedelta

TIER_INTERVALS: dict[str, timedelta] = {
    'DAILY': timedelta(hours=24),
    'WEEKLY': timedelta(days=7),
    'MONTHLY': timedelta(days=30),
}
