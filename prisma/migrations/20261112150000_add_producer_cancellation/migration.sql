ALTER TABLE benchmark_producer_jobs
  DROP CONSTRAINT benchmark_producer_jobs_status_check;

ALTER TABLE benchmark_producer_jobs
  ADD CONSTRAINT benchmark_producer_jobs_status_check
  CHECK (status IN ('accepted', 'running', 'succeeded', 'failed', 'cancelled'));
