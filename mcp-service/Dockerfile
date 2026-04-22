FROM python:3.12-slim

WORKDIR /app

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY . .

ENV PYTHONPATH=/app
ENV MCP_PORT=5000

EXPOSE ${MCP_PORT}

CMD ["sh", "-c", "python main.py"]
