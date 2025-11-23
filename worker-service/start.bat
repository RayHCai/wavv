@echo off
echo ============================================
echo Worker Service - Quick Start
echo ============================================
echo.

echo Starting services with Docker Compose...
docker-compose up -d

echo.
echo ============================================
echo Services are starting up!
echo.
echo Access points:
echo   - FastAPI Docs:  http://localhost:7000/docs
echo   - API Endpoint:  http://localhost:7000
echo   - Flower UI:     http://localhost:5555
echo   - Redis:         localhost:6379
echo.
echo To view logs:    docker-compose logs -f
echo To stop:         docker-compose down
echo ============================================
echo.

pause
