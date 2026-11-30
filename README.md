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
