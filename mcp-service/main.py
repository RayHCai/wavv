"""Entrypoint for the WAVV MCP server (Streamable HTTP)."""

import uvicorn
from starlette.types import ASGIApp, Receive, Scope, Send

from app.auth import AgentAuthMiddleware
from app.server import mcp
from app.settings import settings


class NormalizeMCPHeadersMiddleware:
    """Ensure requests carry the Accept types the MCP streamable-HTTP transport
    requires, and strip trailing slashes so Starlette doesn't 307-redirect."""

    REQUIRED_ACCEPT = b'application/json, text/event-stream'

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope['type'] == 'http':
            # Strip trailing slash
            if scope['path'] != '/' and scope['path'].endswith('/'):
                scope['path'] = scope['path'].rstrip('/')

            # Inject Accept header if missing required MCP content types
            raw_headers = scope.get('headers', [])
            accept = b''
            for name, value in raw_headers:
                if name == b'accept':
                    accept = value.lower()
                    break

            needs_json = b'application/json' not in accept
            needs_sse = b'text/event-stream' not in accept

            if needs_json or needs_sse:
                new_accept = self.REQUIRED_ACCEPT
                if accept:
                    new_accept = accept + b', ' + self.REQUIRED_ACCEPT
                scope['headers'] = [
                    (k, v) for k, v in raw_headers if k != b'accept'
                ] + [(b'accept', new_accept)]

        await self.app(scope, receive, send)


app = mcp.streamable_http_app()

# ASGI middleware executes in reverse registration order.
# Auth is registered last → runs outermost (rejects unauthenticated
# requests before header normalization wastes cycles).
app.add_middleware(NormalizeMCPHeadersMiddleware)
app.add_middleware(AgentAuthMiddleware)

if __name__ == '__main__':
    uvicorn.run(app, host='0.0.0.0', port=settings.MCP_PORT)
