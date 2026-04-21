# syntax=docker/dockerfile:1.7
FROM python:3.12.0-slim

WORKDIR /app

# Install deps first so the layer is cached across source-only changes
COPY shared/requirements.txt shared/requirements.txt
COPY agent_runtime/requirements.txt agent_runtime/requirements.txt
RUN --mount=type=cache,target=/root/.cache/pip \
    pip install \
    -r shared/requirements.txt \
    -r agent_runtime/requirements.txt

# Copy source after deps are installed
COPY shared/ shared/
COPY agent_runtime/ agent_runtime/

ENV PYTHONPATH=/app

# Default: wait for a task payload on stdin (override via TASK_PAYLOAD env var)
CMD ["python", "-m", "agent_runtime.main"]
