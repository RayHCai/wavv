Pre-reqs:
- docker
- Python 3.12

Setup:
- docker compose up --build

Service background:
This is the agent harness that performs any task/chat response

- Router: task routing + publishing
- Child worker: invididual celery workers that run the agent harness
