ALTER TABLE benchmark_creator_jobs
  ADD COLUMN progress_version INTEGER NOT NULL DEFAULT 0
    CHECK (progress_version >= 0);
