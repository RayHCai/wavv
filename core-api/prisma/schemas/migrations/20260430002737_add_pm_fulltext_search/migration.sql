-- Add tsvector generated columns for full-text search on PM entities
-- and a unified search function.

-- Generated tsvector columns (weighted: A = name/title, B = description/body)
ALTER TABLE "projects"
  ADD COLUMN search_vector tsvector
  GENERATED ALWAYS AS (
    setweight(to_tsvector('english', coalesce("name", '')), 'A') ||
    setweight(to_tsvector('english', coalesce("description", '')), 'B')
  ) STORED;

ALTER TABLE "tasks"
  ADD COLUMN search_vector tsvector
  GENERATED ALWAYS AS (
    setweight(to_tsvector('english', coalesce("name", '')), 'A') ||
    setweight(to_tsvector('english', coalesce("description", '')), 'B')
  ) STORED;

ALTER TABLE "task_comments"
  ADD COLUMN search_vector tsvector
  GENERATED ALWAYS AS (
    to_tsvector('english', coalesce("comment", ''))
  ) STORED;

-- GIN indexes for fast @@ lookups
CREATE INDEX idx_project_search ON "projects" USING GIN (search_vector);
CREATE INDEX idx_task_search ON "tasks" USING GIN (search_vector);
CREATE INDEX idx_comment_search ON "task_comments" USING GIN (search_vector);

-- Unified search function across projects, tasks, and comments.
-- ts_headline is only called on the final top-N rows to avoid performance issues.
CREATE OR REPLACE FUNCTION search_pm(
  p_query text,
  p_org_id text,
  p_entity_type text DEFAULT NULL,
  p_project_id text DEFAULT NULL,
  p_limit int DEFAULT 20
)
RETURNS TABLE (
  entity_type text,
  entity_id text,
  title text,
  snippet text,
  rank real,
  project_id text,
  project_name text,
  metadata jsonb
)
LANGUAGE plpgsql STABLE AS $$
DECLARE
  tsq tsquery;
BEGIN
  tsq := websearch_to_tsquery('english', p_query);

  RETURN QUERY
  WITH matches AS (
    -- Projects
    SELECT
      'project'::text AS entity_type,
      p.id::text AS entity_id,
      p.name::text AS title,
      (coalesce(p.description, p.name))::text AS _headline_source,
      ts_rank(p.search_vector, tsq) AS rank,
      p.id::text AS project_id,
      p.name::text AS project_name,
      jsonb_build_object(
        'description', left(p.description, 200),
        'isArchived', p."isArchived",
        'isLocked', p."isLocked"
      ) AS metadata
    FROM "projects" p
    WHERE p."organizationId" = p_org_id
      AND p.search_vector @@ tsq
      AND (p_entity_type IS NULL OR p_entity_type = 'project')
      AND (p_project_id IS NULL OR p.id = p_project_id)

    UNION ALL

    -- Tasks
    SELECT
      'task'::text,
      t.id::text,
      t.name::text,
      (coalesce(t.description, t.name))::text,
      ts_rank(t.search_vector, tsq),
      t."projectId"::text,
      proj.name::text,
      jsonb_build_object(
        'taskNumber', t."taskNumber",
        'sectionId', t."sectionId",
        'approvalStatus', t."approvalStatus",
        'dueAt', t."dueAt"
      )
    FROM "tasks" t
    JOIN "projects" proj ON proj.id = t."projectId"
    WHERE proj."organizationId" = p_org_id
      AND t.search_vector @@ tsq
      AND (p_entity_type IS NULL OR p_entity_type = 'task')
      AND (p_project_id IS NULL OR t."projectId" = p_project_id)

    UNION ALL

    -- Comments
    SELECT
      'comment'::text,
      c.id::text,
      left(c.comment, 80)::text,
      c.comment::text,
      ts_rank(c.search_vector, tsq),
      t2."projectId"::text,
      proj2.name::text,
      jsonb_build_object(
        'taskId', c."parentTaskId",
        'taskName', t2.name,
        'resolved', c.resolved
      )
    FROM "task_comments" c
    JOIN "tasks" t2 ON t2.id = c."parentTaskId"
    JOIN "projects" proj2 ON proj2.id = t2."projectId"
    WHERE proj2."organizationId" = p_org_id
      AND c.search_vector @@ tsq
      AND (p_entity_type IS NULL OR p_entity_type = 'comment')
      AND (p_project_id IS NULL OR t2."projectId" = p_project_id)
  )
  SELECT
    m.entity_type,
    m.entity_id,
    m.title,
    ts_headline('english', m._headline_source, tsq,
      'StartSel=**, StopSel=**, MaxWords=35, MinWords=15, MaxFragments=1'
    ) AS snippet,
    m.rank,
    m.project_id,
    m.project_name,
    m.metadata
  FROM matches m
  ORDER BY m.rank DESC
  LIMIT p_limit;
END;
$$;
