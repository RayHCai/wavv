-- Add version field to documents table for optimistic locking
ALTER TABLE documents ADD COLUMN version INT NOT NULL DEFAULT 1;

-- Add version field to service_jobs table for optimistic locking
ALTER TABLE service_jobs ADD COLUMN version INT NOT NULL DEFAULT 1;

-- Create idempotency_tokens table
CREATE TABLE idempotency_tokens (
    id TEXT PRIMARY KEY,
    token TEXT UNIQUE NOT NULL,
    operation_type TEXT NOT NULL,
    resource_id TEXT NOT NULL,
    result JSONB,
    expires_at TIMESTAMP(3) NOT NULL,
    created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Create indexes for idempotency_tokens
CREATE INDEX idx_idempotency_tokens_token_operation ON idempotency_tokens(token, operation_type);
CREATE INDEX idx_idempotency_tokens_expires_at ON idempotency_tokens(expires_at);

-- Create unique partial index for active jobs (prevents duplicate PENDING/IN_PROGRESS jobs for same document+taskName)
CREATE UNIQUE INDEX idx_unique_active_job_per_document
ON service_jobs(document_id, task_name, status)
WHERE status IN ('PENDING', 'IN_PROGRESS') AND document_id IS NOT NULL;

-- Create indexes for version fields (optional, but helps with optimistic locking queries)
CREATE INDEX idx_documents_version ON documents(id, version);
CREATE INDEX idx_service_jobs_version ON service_jobs(id, version);
