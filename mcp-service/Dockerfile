# syntax=docker/dockerfile:1.7
FROM python:3.12-slim

WORKDIR /app

COPY requirements.txt .
RUN --mount=type=cache,id=mcp-service-pip,target=/root/.cache/pip \
    pip install -r requirements.txt

COPY . .

ENV PYTHONPATH=/app
ENV MCP_PORT=5000

EXPOSE ${MCP_PORT}

CMD ["sh", "-c", "python main.py"]
