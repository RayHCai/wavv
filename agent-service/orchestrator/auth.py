from __future__ import annotations

import os
from typing import Annotated

from fastapi import Depends, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

_bearer_scheme = HTTPBearer()

_SERVICE_SECRET: str | None = os.getenv('SERVICE_SECRET')


async def require_service_secret(
    credentials: Annotated[HTTPAuthorizationCredentials, Depends(_bearer_scheme)],
) -> None:
    """Reject requests whose Bearer token doesn't match SERVICE_SECRET."""
    if not _SERVICE_SECRET:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail='SERVICE_SECRET is not configured',
        )
    if credentials.credentials != _SERVICE_SECRET:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail='Invalid service secret',
        )
