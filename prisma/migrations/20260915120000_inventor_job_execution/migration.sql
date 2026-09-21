ALTER TABLE benchmark_creator_jobs
  DROP CONSTRAINT benchmark_creator_jobs_status_check,
  ADD CONSTRAINT benchmark_creator_jobs_status_check
    CHECK (status IN ('accepted', 'running', 'succeeded', 'failed')),
  ADD COLUMN lease_token UUID,
  ADD COLUMN lease_expires_at TIMESTAMPTZ(6),
  ADD COLUMN attempt INTEGER NOT NULL DEFAULT 0 CHECK (attempt >= 0),
  ADD COLUMN progress JSONB,
  ADD COLUMN result JSONB,
  ADD COLUMN result_hash CHAR(64),
  ADD COLUMN updated_at TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP;

CREATE INDEX benchmark_creator_jobs_pending_idx
  ON benchmark_creator_jobs (created_at)
  WHERE status IN ('accepted', 'running');
