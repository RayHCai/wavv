# Multi-stage Dockerfile for FastAPI + Celery Crawler Service
FROM python:3.12-slim as base

# Set environment variables
ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1

# Install system dependencies
RUN apt-get update && apt-get install -y \
    curl \
    && rm -rf /var/lib/apt/lists/*

# Set working directory
WORKDIR /app

# Copy requirements first for better caching
COPY requirements.txt .

# Install Python dependencies
RUN pip install --upgrade pip && \
    pip install -r requirements.txt

# Install Playwright Chromium browser (requires root)
# playwright install-deps fails on Debian Trixie, so install deps manually
RUN apt-get update && apt-get install -y --no-install-recommends \
    libnss3 libnspr4 libatk1.0-0 libatk-bridge2.0-0 libcups2 libdbus-1-3 \
    libdrm2 libxkbcommon0 libatspi2.0-0 libxcomposite1 libxdamage1 \
    libxfixes3 libxrandr2 libgbm1 libpango-1.0-0 libcairo2 libasound2 \
    fonts-unifont fonts-liberation \
    && rm -rf /var/lib/apt/lists/* \
    && playwright install chromium

# Copy application code
COPY ./app ./app

# Create non-root user
RUN useradd -m -u 1000 crawler && \
    chown -R crawler:crawler /app

# Switch to non-root user
USER crawler

# Expose port for FastAPI
EXPOSE 7100

# Default command (can be overridden in docker-compose.yml)
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "7100"]
