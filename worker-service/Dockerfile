# Multi-stage Dockerfile for FastAPI + Celery Worker Service
FROM python:3.10-slim as base

# Set environment variables
ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1

# Install system dependencies (including OpenCV requirements, LibreOffice, and qpdf)
RUN apt-get update && apt-get install -y \
    curl \
    libpq-dev \
    gcc \
    libgl1 \
    libglib2.0-0 \
    libsm6 \
    libxext6 \
    libxrender1 \
    libxcb1 \
    libreoffice-calc \
    libreoffice-writer \
    libreoffice-core \
    qpdf \
    && rm -rf /var/lib/apt/lists/*

# Set working directory
WORKDIR /app

# Copy requirements first for better caching
COPY requirements.txt .

# Install Python dependencies
RUN pip install --upgrade pip && \
    pip install -r requirements.txt

# Copy application code
COPY ./app ./app
COPY ./scripts ./scripts

# Create non-root user
RUN useradd -m -u 1000 worker && \
    chown -R worker:worker /app

# Switch to non-root user
USER worker

# Pre-download EasyOCR models (used by Docling for OCR)
# This avoids runtime downloads and race conditions in concurrent workers
RUN python -c "import easyocr; easyocr.Reader(['en'], gpu=False)"

# Expose port for FastAPI
EXPOSE 7000

# Default command (can be overridden in docker-compose.yml)
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "7000"]
