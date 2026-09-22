import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { vector } from '@electric-sql/pglite/vector';
import { Prisma } from '@/generated/prisma/client';
import { PrismaService } from '@/prisma/prisma.service';
import { BenchmarkSearchRepository } from '../benchmark-search.repository';

// Real PostgreSQL/pgvector in WASM; runs the production SQL and migration,
// without requiring a developer's database or Docker daemon.
describe('PostgreSQL hybrid retrieval', () => {
  let db: PGlite;
  let repository: BenchmarkSearchRepository;
  const updatedAt = new Date('2026-09-20T12:00:00Z');

  beforeAll(async () => {
    db = new PGlite({ extensions: { vector } });
    await db.exec(`
      CREATE TABLE benchmarks (id text PRIMARY KEY, deleted_at timestamptz,
        name text, name_en text, description text, description_en text);
      CREATE TABLE benchmark_tests (
        id varchar(160) PRIMARY KEY, benchmark_id text, updated_at timestamptz,
        validation_status text DEFAULT 'published', deleted_at timestamptz,
        name text, name_en text, description text, description_en text
      );
      CREATE TABLE recommendation_requests (id text);
      INSERT INTO benchmarks (id) VALUES ('suite');
    `);
    for (const name of ['20260822190000_add_pgvector_retrieval', '20260920120000_add_hybrid_search']) {
      await db.exec(readFileSync(resolve('prisma/migrations', name, 'migration.sql'), 'utf8'));
    }
    repository = new BenchmarkSearchRepository({
      $queryRaw: async (query: Prisma.Sql | TemplateStringsArray, ...values: unknown[]) => {
        const sql = Array.isArray(query)
          ? Prisma.sql(query, ...values)
          : query as Prisma.Sql;
        return (await db.query(sql.text, sql.values)).rows;
      },
      $executeRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
        const sql = Prisma.sql(strings, ...values);
        return (await db.query(sql.text, sql.values)).affectedRows;
      },
    } as unknown as PrismaService);
  }, 60_000);

  afterAll(async () => { await db?.close(); });
  beforeEach(async () => { await db.exec('DELETE FROM benchmark_search_documents; DELETE FROM benchmark_tests;'); });

  async function insert(id: string, document: string, embedding = [1, 0], spec = 'test') {
    await db.query('INSERT INTO benchmark_tests (id, benchmark_id, updated_at) VALUES ($1, $2, $3)',
      [id, 'suite', updatedAt]);
    await repository.upsertDocument({
      benchmarkTestId: id, documentText: document, contentHash: 'hash',
      embedding, embeddingSpecId: spec, sourceUpdatedAt: updatedAt,
    });
  }
  const search = (query: string, limit = 20) => repository.search({
    query, embedding: [1, 0], embeddingSpecId: 'test', limit,
  });

  it('fuses semantic and Russian morphological matches without an external ranker', async () => {
    await insert('vector', 'Image classification', [1, 0]);
    await insert('text', 'Медицинские ответы врача', [0, 1]);
    const results = await search('медицинский ответ');
    expect(results.map((row) => row.benchmarkId)).toEqual(['text', 'vector']);
    expect(results[0]?.score).toBeGreaterThan(results[1].score);
    expect(results[0]?.vectorScore).toBe(0);
  });

  it('supports English stemming, keeps full text current after upsert', async () => {
    await insert('text', 'Running tests', [0, 1]);
    await insert('vector', 'Other', [1, 0]);
    expect((await search('run test'))[0]?.benchmarkId).toBe('text');
    await repository.upsertDocument({ benchmarkTestId: 'text', documentText: 'Unrelated',
      contentHash: 'changed', embedding: [0, 1], embeddingSpecId: 'test', sourceUpdatedAt: updatedAt });
    expect((await search('run test'))[0]?.benchmarkId).toBe('vector');
  });

  it('excludes stale, deleted, unpublished and incompatible vector spaces', async () => {
    for (const id of ['valid', 'validation', 'stale', 'deleted', 'draft']) await insert(id, 'Медицина');
    await insert('other-spec', 'Медицина', [1, 0], 'old-model');
    await insert('other-dimension', 'Медицина', [1, 0, 0]);
    await db.exec(`UPDATE benchmark_tests SET updated_at = updated_at + interval '1 second' WHERE id = 'stale';
      UPDATE benchmark_tests SET deleted_at = now() WHERE id = 'deleted';
      UPDATE benchmark_tests SET validation_status = 'draft' WHERE id = 'draft';
      UPDATE benchmark_tests SET validation_status = 'validation' WHERE id = 'validation';`);
    expect((await search('медицина')).map((row) => row.benchmarkId)).toEqual(['valid', 'validation']);
    await db.exec('UPDATE benchmarks SET deleted_at = now() WHERE id = \'suite\'');
    expect(await search('медицина')).toEqual([]);
    await db.exec('UPDATE benchmarks SET deleted_at = NULL WHERE id = \'suite\'');
  });

  it('finds missing or stale validation documents for deployment catch-up', async () => {
    await insert('current', 'Data');
    await insert('missing', 'Data');
    await insert('old', 'Data', [1, 0], 'old-spec');
    await db.exec('UPDATE benchmark_tests SET validation_status = \'validation\'; DELETE FROM benchmark_search_documents WHERE benchmark_test_id = \'missing\';');
    expect(await repository.findOutOfSyncIds('test', 2)).toEqual(['missing', 'old']);
    await db.exec('UPDATE benchmark_tests SET validation_status = \'draft\' WHERE id = \'old\';');
    expect(await repository.findOutOfSyncIds('test', 2)).toEqual(['missing']);
  });

  it('reports why a searchable row is missing from the hybrid index', async () => {
    await insert('current', 'Data');
    await insert('stale', 'Data');
    await insert('other-spec', 'Data', [1, 0], 'old-spec');
    await db.query('INSERT INTO benchmark_tests (id, benchmark_id, updated_at) VALUES ($1, $2, $3)',
      ['unindexed', 'suite', updatedAt]);
    await db.exec('UPDATE benchmark_tests SET updated_at = updated_at + interval \'1 second\' WHERE id = \'stale\'');

    expect(await repository.indexDiagnostics('test', 2)).toEqual({
      searchable: 4, indexed: 3, matchingSpec: 2,
      matchingDimensions: 3, current: 2, eligible: 1,
    });
  });

  it('searches source text without indexed documents and filters hidden rows', async () => {
    for (const [id, name, status] of [
      ['a', 'Русский язык', 'published'], ['b', 'Тесты на русский язык', 'validation'],
      ['draft', 'Русский язык', 'draft'], ['deleted', 'Русский язык', 'published'],
      ['other', 'English math', 'published'],
    ]) {
      await db.query(`INSERT INTO benchmark_tests
        (id, benchmark_id, updated_at, name, validation_status) VALUES ($1,'suite',$2,$3,$4)`,
      [id, updatedAt, name, status]);
    }
    await db.exec('UPDATE benchmark_tests SET deleted_at = now() WHERE id = \'deleted\'');
    expect((await repository.searchNaive('РУССКИЙ язык', 20)).map((r) => r.benchmarkId)).toEqual(['a', 'b']);
    expect((await repository.searchNaive('русский язык', 1)).map((r) => r.benchmarkId)).toEqual(['a']);
    expect(await repository.searchNaive('%_!!!', 20)).toEqual([]);
    expect(await repository.searchNaive('\'); DROP TABLE benchmark_tests; --', 20)).toEqual([]);
    await db.exec('UPDATE benchmarks SET deleted_at = now() WHERE id = \'suite\'');
    expect(await repository.searchNaive('русский', 20)).toEqual([]);
    await db.exec('UPDATE benchmarks SET deleted_at = NULL WHERE id = \'suite\'');
  });

  it('handles punctuation, stop words and SQL-like input safely with stable ties', async () => {
    await insert('a', 'Data');
    await insert('b', 'Data');
    for (const query of ['и в на', '!!!', '\'); DROP TABLE benchmark_tests; --']) {
      expect((await search(query, 1)).map((row) => row.benchmarkId)).toEqual(['a']);
    }
    expect(await db.query('SELECT COUNT(*) FROM benchmark_tests')).toEqual(
      expect.objectContaining({ rows: [{ count: 2 }] })
    );
  });
});
