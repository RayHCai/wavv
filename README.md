# WAVV

WAVV is an AI workspace for tax professionals. A firm connects its SharePoint, WAVV ingests and indexes the documents, and a Claude-powered agent answers questions and runs tasks against both the firm's own files and crawled external tax law. Each service used to live in its own repo under `wavv-llc`. This monorepo combines them, with each one's full git history kept under its own folder.

## Architecture

```mermaid
flowchart LR
  subgraph vercel["Vercel"]
    frontend["frontend<br/>Next.js · React · Clerk"]
  end

  clerk["Clerk<br/>auth"]
  sharepoint["SharePoint<br/>(Microsoft Graph)"]
  web["External tax law<br/>sites"]

  subgraph api["API"]
    core["core-api<br/>Express · Prisma"]
  end

  subgraph agents["Agent"]
    agent["agent-service<br/>FastAPI router + Celery workers"]
    mcp["mcp-service<br/>MCP tools · auth"]
  end

  subgraph ingest["Ingestion & retrieval"]
    orch["orchestrator-service<br/>SQS listener / task router"]
    worker["worker-service<br/>chunk · OCR · embed · retrieve"]
    crawler["crawler-service<br/>manual + scheduled crawls"]
  end

  subgraph aws["AWS (infrastructure/ · Terraform)"]
    sqs[["SQS FIFO queues<br/>sharepoint-sync · reembed ·<br/>reprocess · delete · s3-event"]]
    s3[(S3)]
    gpu["GPU EC2 worker<br/>Docling / EasyOCR"]
    scaler["EventBridge + Lambda<br/>GPU scaler"]
  end

  pg[(PostgreSQL)]
  redis[(Redis<br/>Celery broker)]
  weaviate[(Weaviate<br/>vectors)]
  llm["Anthropic Claude ·<br/>Voyage embeddings"]

  frontend -- "REST + SSE task stream" --> core
  frontend --> clerk
  core --> clerk
  core --> pg
  core -- "presigned uploads" --> s3
  core -- "enqueue jobs" --> sqs
  core -- "agent tasks" --> agent
  core --> worker
  core --> crawler

  agent <--> redis
  agent -- "tool calls" --> mcp
  mcp --> core
  agent -- "progress" --> core
  agent --> llm

  s3 -- "object events" --> sqs
  sqs --> orch
  orch --> sharepoint
  orch -- "dispatch" --> worker
  orch --> core

  worker <--> redis
  worker --> weaviate
  worker --> llm
  worker --> core
  redis -. "GPU queue" .-> gpu
  scaler -- "start when work is queued" --> gpu

  crawler --> web
  crawler <--> redis
  crawler --> llm
  crawler --> core
```

## Services

| Folder | Stack | What it does |
| --- | --- | --- |
| [`frontend/`](frontend) | Next.js, React, Tailwind, Clerk | The web app. Talks only to `core-api`, including the SSE stream for agent task progress. Deploys to Vercel. |
| [`core-api/`](core-api) | Node 22, Express, Prisma (Postgres), Clerk, Redis, Resend | The system of record: users, orgs, documents, chats and agent tasks. Issues S3 uploads, puts ingestion jobs on SQS, and starts agent tasks. |
| [`agent-service/`](agent-service) | Python 3.12, FastAPI, Celery, Anthropic, Langfuse | The agent harness. A router takes task and chat requests from `core-api` and hands them to Celery workers that run the agent loop. |
| [`mcp-service/`](mcp-service) | Python, MCP | The tools the agent calls, and the auth layer between the agent and `core-api`. |
| [`orchestrator-service/`](orchestrator-service) | Python 3.12, FastAPI, aioboto3 | Listens on the SQS queues (SharePoint sync, re-embed, reprocess, delete, S3 events) and routes each job to `worker-service`. |
| [`worker-service/`](worker-service) | Python 3.12, FastAPI, Celery, Docling, Voyage, Weaviate | Ingestion (parsing, OCR, chunking, embedding) and retrieval over internal and external sources. Heavy OCR runs on a GPU queue. |
| [`crawler-service/`](crawler-service) | Python 3.12, FastAPI, Celery, Playwright | Gathers external tax law, by hand through its router or on a schedule. |
| [`infrastructure/`](infrastructure) | Terraform | AWS: VPC and networking, the ECS cluster and services, SQS queues and DLQs, S3, the GPU worker and its EventBridge/Lambda scaler, and CloudWatch monitoring. |

## Running it locally

Each service is still self-contained, so run it from its own folder; its README lists the prerequisites. Create each service's env file from its `.env.example` first. Real env files are git-ignored and were stripped from the imported history.

```sh
# Node services (node 22.19.0, yarn)
cd core-api && yarn && yarn run dev:local
cd frontend && yarn && yarn run dev:local     # points at the local core-api

# Python services (Docker, Python 3.12)
cd agent-service && docker compose up --build
cd worker-service && docker compose up --build
cd crawler-service && docker compose up --build
cd orchestrator-service && docker compose -f docker-compose.dev.yml up --build
cd mcp-service && python main.py

# Infrastructure
cd infrastructure/environments/deploy && terraform init && terraform apply
```

## History

Each folder's commits come from that repo's default branch (`development` for `frontend`, `core-api` and `worker-service`; `staging` for `orchestrator-service` and `infrastructure`; `master` for the rest). Each one is merged into `main` as one merge commit, so `git log -- <folder>` shows that service's full history. Committed secrets were removed from the history before the merge: `.env.*` files (except examples), Terraform state and `.tfvars` files, and one API key in an old `core-api/.env.example`.
