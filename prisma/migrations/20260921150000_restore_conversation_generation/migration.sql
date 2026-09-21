ALTER TYPE "ConversationStatus" ADD VALUE IF NOT EXISTS 'generating';

ALTER TABLE benchmark_creator_jobs
  ADD COLUMN num_tasks INTEGER CHECK (num_tasks BETWEEN 1 AND 100);
