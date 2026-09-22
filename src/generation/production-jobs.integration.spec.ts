import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { HttpException } from '@nestjs/common';
import { Prisma } from '@/generated/prisma/client';
import { PrismaService } from '@/prisma/prisma.service';
import { ProductionJobsService } from './production-jobs.service';

describe('Producer jobs (PostgreSQL)', () => {
  let db: PGlite;
  let service: ProductionJobsService;
  const sessionId = '14a2b43e-8935-4077-a30e-635f708d904f';
  const creatorId = 'e55fb605-cf9f-4e61-9df0-c5a1ebad0114';
  const seeds = [{ question: 'Seed 1', answer: 'A' }, { question: 'Seed 2', answer: 'B' }];

  beforeAll(async () => {
    db = new PGlite();
    await db.exec(`
      CREATE TABLE conversations (id uuid PRIMARY KEY, user_id text NOT NULL);
      CREATE TABLE benchmark_creator_jobs (
        id uuid PRIMARY KEY, interview_session_id text NOT NULL UNIQUE,
        brief jsonb NOT NULL, status text NOT NULL, result jsonb
      );
    `);
    await db.exec(readFileSync(resolve('prisma/migrations/20260923120000_benchmark_producer_jobs/migration.sql'), 'utf8'));
    const adapter = (connection: { query: PGlite['query'] }): unknown => ({
      $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
        const sql = Prisma.sql(strings, ...values);
        return (await connection.query<Record<string, unknown>>(sql.text, sql.values)).rows;
      },
      $executeRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
        const sql = Prisma.sql(strings, ...values);
        return (await connection.query(sql.text, sql.values)).affectedRows;
      },
      $transaction: (callback: (tx: unknown) => Promise<unknown>) =>
        db.transaction((tx) => callback(adapter(tx))),
    });
    service = new ProductionJobsService(adapter(db) as PrismaService);
  }, 60_000);

  afterAll(async () => { await db?.close(); });

  beforeEach(async () => {
    await db.exec('DELETE FROM benchmark_producer_jobs; DELETE FROM benchmark_creator_jobs; DELETE FROM conversations;');
    await db.query('INSERT INTO conversations(id,user_id) VALUES ($1,$2)', [sessionId, 'owner']);
    await db.query(
      'INSERT INTO benchmark_creator_jobs(id,interview_session_id,brief,status,result) VALUES ($1,$2,$3::jsonb,$4,$5::jsonb)',
      [creatorId, sessionId, JSON.stringify({ schema_version: '1.0' }), 'succeeded',
        JSON.stringify({ status: 'succeeded', source: 'evolution', examples: seeds })]
    );
  });

  it('requires completed inventor examples', async () => {
    await db.query('UPDATE benchmark_creator_jobs SET status=$1 WHERE id=$2', ['running', creatorId]);
    await expect(service.startForOwner(sessionId, 'owner', { numTasks: 3 }))
      .rejects.toBeInstanceOf(HttpException);
    await db.query('UPDATE benchmark_creator_jobs SET status=$1, result=NULL WHERE id=$2',
      ['succeeded', creatorId]);
    await expect(service.startForOwner(sessionId, 'owner', { numTasks: 3 }))
      .rejects.toBeInstanceOf(HttpException);
  });

  it('starts only from inventor results, tracks examples, and preserves inventor output', async () => {
    const initial = await service.getForOwner(sessionId, 'owner');
    expect(initial).toEqual({ jobId: null, status: 'none', requestedCount: null,
      generatedCount: 0, examples: [], error: null });
    await expect(service.startForOwner(sessionId, 'other', { numTasks: 3 })).rejects.toBeInstanceOf(HttpException);
    await expect(service.startForOwner(sessionId, 'owner', { numTasks: 1001 })).rejects.toBeInstanceOf(HttpException);
    const started = await service.startForOwner(sessionId, 'owner', { numTasks: 3 });
    expect(started).toMatchObject({ status: 'queued', requestedCount: 3, generatedCount: 0 });
    await expect(service.startForOwner(sessionId, 'owner', { numTasks: 3 })).rejects.toBeInstanceOf(HttpException);
    const claimed = (await service.claim()).job;
    expect(claimed).toMatchObject({ job_id: started.jobId, interview_session_id: sessionId,
      num_tasks: 3, examples: seeds, attempt: 1 });
    await service.heartbeat(String(claimed.job_id), {
      lease_token: claimed.lease_token, progress_version: 1,
      progress: { phase: 'generating', generated_examples: 2 },
    });
    expect(await service.getForOwner(sessionId, 'owner')).toMatchObject({ status: 'running',
      requestedCount: 3, generatedCount: 2 });
    const produced = [{ question: 'New 1' }, { question: 'New 2' }, { question: 'New 3' }];
    await expect(service.complete(String(claimed.job_id), { lease_token: claimed.lease_token,
      result: { status: 'succeeded', source: 'producer', examples: produced.slice(0, 2) },
    })).rejects.toBeInstanceOf(HttpException);
    await service.complete(String(claimed.job_id), { lease_token: claimed.lease_token,
      result: { status: 'succeeded', source: 'producer', examples: produced },
    });
    expect(await service.getForOwner(sessionId, 'owner')).toEqual({ jobId: started.jobId,
      status: 'succeeded', requestedCount: 3, generatedCount: 3,
      examples: produced, error: null });
    const creator = await db.query<{ result: { examples: unknown[] } }>(
      'SELECT result FROM benchmark_creator_jobs WHERE id=$1', [creatorId]
    );
    expect(creator.rows[0].result.examples).toEqual(seeds);
  });

  it('allows a failed production to be retried with a new count and job ID', async () => {
    const first = await service.startForOwner(sessionId, 'owner', { numTasks: 2 });
    const claimed = (await service.claim()).job;
    await service.complete(String(claimed.job_id), { lease_token: claimed.lease_token,
      result: { status: 'failed', error: { code: 'model_error' } },
    });
    expect(await service.getForOwner(sessionId, 'owner')).toMatchObject({ status: 'failed',
      error: { code: 'model_error' } });
    const retried = await service.startForOwner(sessionId, 'owner', { numTasks: 4 });
    expect(retried).toMatchObject({ status: 'queued', requestedCount: 4, generatedCount: 0 });
    expect(retried.jobId).not.toBe(first.jobId);
    expect((await service.claim()).job).toMatchObject({ job_id: retried.jobId, num_tasks: 4 });
  });
});
