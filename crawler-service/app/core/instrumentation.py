"""Shared OpenTelemetry / Langfuse instrumentation setup."""

from app.core.config import settings


def init_anthropic_instrumentation() -> None:
    """Initialize Anthropic OTEL instrumentation if Langfuse is configured."""
    if settings.LANGFUSE_SECRET_KEY:
        from opentelemetry.instrumentation.anthropic import AnthropicInstrumentor

        AnthropicInstrumentor().instrument()
