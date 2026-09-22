ALTER TABLE benchmark_creator_jobs
  DROP CONSTRAINT benchmark_creator_jobs_status_check,
  ADD CONSTRAINT benchmark_creator_jobs_status_check
    CHECK (status IN ('accepted', 'running', 'succeeded', 'failed', 'cancelled'));
