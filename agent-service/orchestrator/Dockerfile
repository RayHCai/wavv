# syntax=docker/dockerfile:1.7
FROM python:3.12.0-slim

WORKDIR /app

# Install deps first so the layer is cached across source-only changes
COPY shared/requirements.txt shared/requirements.txt
COPY orchestrator/requirements.txt orchestrator/requirements.txt
RUN --mount=type=cache,target=/root/.cache/pip \
    pip install \
    -r shared/requirements.txt \
    -r orchestrator/requirements.txt

# Copy source after deps are installed
COPY shared/ shared/
COPY orchestrator/ orchestrator/

ENV PYTHONPATH=/app
ENV ORCHESTRATOR_PORT=8000

CMD uvicorn orchestrator.main:app --host 0.0.0.0 --port ${ORCHESTRATOR_PORT}
