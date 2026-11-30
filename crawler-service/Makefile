.PHONY: help install dev-setup format lint test clean docker-up docker-down docker-logs redis-cli

help:
	@echo "Crawler Service - Available Commands:"
	@echo ""
	@echo "  make install      - Install Python dependencies"
	@echo "  make dev-setup    - Setup development environment"
	@echo "  make format       - Format code with ruff"
	@echo "  make lint         - Lint code with ruff and mypy"
	@echo "  make test         - Run tests"
	@echo "  make clean        - Clean temporary files"
	@echo ""
	@echo "  make docker-up    - Start all services with Docker Compose"
	@echo "  make docker-down  - Stop all services"
	@echo "  make docker-logs  - View Docker logs"
	@echo "  make redis-cli    - Connect to Redis CLI"
	@echo ""
	@echo "  make run-api      - Run FastAPI server locally"
	@echo "  make run-worker   - Run Celery worker locally"
	@echo "  make run-beat     - Run Celery Beat scheduler locally"
	@echo "  make run-flower   - Run Flower monitoring UI"
	@echo ""

install:
	pip install --upgrade pip
	pip install -r requirements.txt

dev-setup:
	pip install --upgrade pip
	pip install -r requirements.txt
	pre-commit install
	@echo "Development environment ready!"

format:
	ruff format .
	ruff check . --fix

lint:
	ruff check .
	mypy app/

test:
	pytest --cov=app tests/

clean:
	find . -type d -name "__pycache__" -exec rm -rf {} +
	find . -type f -name "*.pyc" -delete
	find . -type d -name ".pytest_cache" -exec rm -rf {} +
	find . -type d -name ".ruff_cache" -exec rm -rf {} +
	find . -type d -name "*.egg-info" -exec rm -rf {} +
	rm -rf htmlcov/
	rm -rf .coverage

# Docker commands
docker-up:
	docker-compose up -d
	@echo "Services started. Access:"
	@echo "  - API: http://localhost:7100/docs"
	@echo "  - Flower: http://localhost:5556"

docker-down:
	docker-compose down

docker-logs:
	docker-compose logs -f

docker-rebuild:
	docker-compose down
	docker-compose build --no-cache
	docker-compose up -d

redis-cli:
	docker-compose exec redis redis-cli

# Local development commands
run-api:
	uvicorn app.main:app --reload --host 0.0.0.0 --port 7100

run-worker:
	celery -A app.services.celery_app worker --loglevel=info --concurrency=4 -Q crawl

run-beat:
	celery -A app.services.celery_app beat --loglevel=info

run-flower:
	celery -A app.services.celery_app flower --port=5556

# Celery management
celery-purge:
	celery -A app.services.celery_app purge -f

celery-status:
	celery -A app.services.celery_app inspect active

# Production commands
prod-install:
	pip install --no-cache-dir -r requirements.txt

prod-run:
	uvicorn app.main:app --host 0.0.0.0 --port 7100 --workers 4
