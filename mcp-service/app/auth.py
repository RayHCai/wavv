"""Per-request auth token handling.

The calling agent sends its auth token via the Authorization header.
A middleware extracts it into a ContextVar so the core-api client can
forward it on every outbound request.
"""

from contextvars import ContextVar

from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Receive, Scope, Send

# Holds the Bearer token for the current request.
agent_auth_token: ContextVar[str] = ContextVar('agent_auth_token')


class AgentAuthMiddleware:
    """ASGI middleware that requires a Bearer token on every HTTP request."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope['type'] != 'http':
            await self.app(scope, receive, send)
            return

        headers = dict(scope.get('headers', []))
        raw_auth = headers.get(b'authorization', b'').decode()

        if not raw_auth.startswith('Bearer '):
            response = JSONResponse(
                {'error': 'Missing or invalid Authorization header'},
                status_code=401,
            )
            await response(scope, receive, send)
            return

        agent_auth_token.set(raw_auth.removeprefix('Bearer '))
        await self.app(scope, receive, send)
