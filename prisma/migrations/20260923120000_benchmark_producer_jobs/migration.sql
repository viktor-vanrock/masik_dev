CREATE TABLE benchmark_producer_jobs (
  id UUID PRIMARY KEY,
  interview_session_id TEXT NOT NULL UNIQUE,
  creator_job_id UUID NOT NULL REFERENCES benchmark_creator_jobs(id),
  brief JSONB NOT NULL,
  seed_examples JSONB NOT NULL,
  requested_count INTEGER NOT NULL CHECK (requested_count BETWEEN 1 AND 1000),
  status VARCHAR(32) NOT NULL CHECK (status IN ('accepted', 'running', 'succeeded', 'failed')),
  lease_token UUID,
  lease_expires_at TIMESTAMPTZ(6),
  attempt INTEGER NOT NULL DEFAULT 0 CHECK (attempt >= 0),
  progress JSONB,
  progress_version INTEGER NOT NULL DEFAULT 0 CHECK (progress_version >= 0),
  result JSONB,
  result_hash CHAR(64),
  created_at TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX benchmark_producer_jobs_pending_idx
  ON benchmark_producer_jobs (created_at)
  WHERE status IN ('accepted', 'running');
