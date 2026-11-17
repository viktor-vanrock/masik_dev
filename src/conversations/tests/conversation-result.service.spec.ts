import { createHash } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { NotFoundException } from '@nestjs/common';
import { CatalogEntryService } from '@/catalog/catalog-entry/catalog-entry.service';
import { SettingsAggregateService } from '@/catalog/settings/settings-aggregate.service';
import { Prisma } from '@/generated/prisma/client';
import { BenchmarkJobsService } from '@/generation/benchmark-jobs.service';
import { stableStringify } from '@/generation/job-contract';
import { PrismaService } from '@/prisma/prisma.service';
import { ConversationResultService } from '../conversation-result.service';

const id = '11111111-1111-4111-8111-111111111111';
const sourceId = '22222222-2222-4222-8222-222222222222';
const suiteId = '33333333-3333-4333-8333-333333333333';
const metricId = '44444444-4444-4444-8444-444444444444';
const languageId = '55555555-5555-4555-8555-555555555555';
const difficultyId = '66666666-6666-4666-8666-666666666666';
const domainId = '77777777-7777-4777-8777-777777777777';
const taskTypeId = '88888888-8888-4888-8888-888888888888';
const modalityId = '99999999-9999-4999-8999-999999999999';
const distribution = { min: 1, median: 2, max: 3 };
const requirements = {
  goal: 'Проверка налоговых знаний', scope: 'Налоги', input_format: 'Текст вопроса', output_format: '4 варианта',
  language: 'Русский', difficulty: 'Средняя', evaluation: 'Accuracy', task_count: '2',
};
const source = {
  testId: sourceId, revision: 2, name: 'Исходный тест', description: 'Source description',
  specification: { ...requirements }, examples: [{ input: 'Old question', output: 'Old answer' }],
  references: [{ title: 'Source paper', url: 'https://example.test/paper' }],
  taskProperties: {
    id: sourceId, aggregateVersion: 2, specificationLockedAt: null, specificationLockReason: null,
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', deletedAt: null,
    specification: {
      suiteId, name: 'Исходный тест', nameEn: 'Original', description: 'Source description',
      subGroupIds: [], abilityTaxonIds: [], modalityIds: [modalityId], capabilityIds: [], domainIds: [domainId],
      subdomainIds: [], abilityTags: [], skills: [], metricIds: [metricId], examples: [], datasetSubsamples: [],
      references: [], links: [{ type: 'dataset', title: 'Original dataset', url: 'https://example.test/original' }],
      sizeInSamples: 1000, medianSampleSizeWords: 20, requestLengthDist: distribution, responseLengthDist: distribution,
      isDifficultyAutoCalculated: false, isGenerated: false, languageId, difficultyId, taskTypeId,
    },
  },
};
const brief = {
  schema_version: '1.0', task_context: { real_world_tasks: requirements.goal },
  quality_requirements: { success_criterion: 'Accuracy' }, taxonomy: { knowledge_level: 'L2' },
  test: { input: { modalities: ['text'] }, output: { modalities: ['text'] }, output_format: 'mcqa' },
};
const settingsValue = {
  taxonomy: { macroGroups: [], subGroups: [], abilityTaxons: [] },
  parameters: {
    languages: [{ id: languageId, name: 'Русский', nameEn: 'Russian' }, { id: 'English', name: 'Английский', nameEn: 'English' }],
    difficulties: [{ id: difficultyId, name: 'Средняя', nameEn: 'Medium' }],
    taskTypes: [{ id: taskTypeId, name: 'Выбор ответа', nameEn: 'mcqa' }],
    modalities: [{ id: modalityId, name: 'Текст', nameEn: 'text' }], capabilities: [],
  }, domains: { domains: [{ id: domainId, name: 'Налоги', nameEn: 'Tax' }], subdomains: [] },
};

function material(updates: Partial<typeof requirements> = {}, name: string | null = 'Новая версия') {
  const confirmed = { ...requirements, ...updates };
  const delta = 'Улучшить вопросы';
  const confirmation = { revision: '', requirements: confirmed, benchmark_name: name, delta, confirmed: true };
  confirmation.revision = createHash('sha256').update(stableStringify({ conversationId: id, sourceTestId: sourceId,
    sourceRevision: 2, delta, requirements: confirmed, benchmark_name: name })).digest('hex');
  const row = {
    intent: 'create_new', role: 'USER', improvement_source: structuredClone(source),
    agent_context: { requirements: confirmed, benchmark_name: name,
      modification: { sourceTestId: sourceId, sourceRevision: 2, delta, confirmation } },
    creator_id: 'current-creator', producer_creator_id: 'current-creator', creator_status: 'succeeded', producer_status: 'succeeded',
    brief, producer_brief: brief, schema_version: '1.0', num_tasks: 2,
    request_hash: '', examples: [{ question: 'New question', choices: ['Yes', 'No'], correct_answer: 'A', solution: 'New explanation' }],
  };
  row.request_hash = createHash('sha256').update(stableStringify({ interview_session_id: id, schema_version: '1.0',
    brief, num_tasks: 2, improvement: { sourceTestId: sourceId, sourceRevision: 2, confirmation } })).digest('hex');
  return row;
}

describe('ConversationResultService', () => {
  let row = material();
  const prisma = {
    $queryRaw: jest.fn(), $transaction: jest.fn(), conversation: { update: jest.fn() },
    catalogEntry: { findUnique: jest.fn() }, catalogTestProjection: { findFirst: jest.fn() },
    catalogBenchmarkProjection: { findFirst: jest.fn() },
    outboxMessage: { findFirst: jest.fn() }, metricDefinition: { findMany: jest.fn() },
  };
  const catalog = { submit: jest.fn(), findOwnById: jest.fn() };
  const settings = { getAll: jest.fn() };
  const service = new ConversationResultService(prisma as unknown as PrismaService,
    catalog as unknown as CatalogEntryService, settings as unknown as SettingsAggregateService,
    new BenchmarkJobsService(prisma as unknown as PrismaService));
  const receipt = { operationId: 'operation', aggregateId: 'new-test', aggregateType: 'test', status: 'queued' };

  beforeEach(() => {
    jest.resetAllMocks();
    row = material();
    prisma.$transaction.mockImplementation((work) => work(prisma));
    prisma.$queryRaw.mockImplementation(() => Promise.resolve([row]));
    prisma.catalogEntry.findUnique.mockResolvedValue(null);
    prisma.catalogTestProjection.findFirst.mockResolvedValue(null);
    prisma.catalogBenchmarkProjection.findFirst.mockResolvedValue({ benchmarkId: suiteId });
    prisma.metricDefinition.findMany.mockResolvedValue([{ id: metricId, name: 'Accuracy' }]);
    settings.getAll.mockResolvedValue(settingsValue);
    catalog.submit.mockResolvedValue(receipt);
  });

  it('submits a new server-owned result with actual tasks/count and no old dataset links', async () => {
    const original = structuredClone(source);
    expect(await service.submit(id, 'owner')).toEqual(receipt);
    expect(catalog.submit).toHaveBeenCalledWith(expect.objectContaining({
      sourceConversationId: id, suiteId, name: 'Новая версия', nameEn: 'Новая версия',
      languageId, difficultyId, domainIds: [domainId], taskTypeId, modalityIds: [modalityId], metrics: ['Accuracy'],
      sizeInSamples: 1, examples: [{ input: 'New question\nA. Yes\nB. No', output: 'A', explanation: 'New explanation' }],
      codebase: null, links: [], datasetSubsamples: [], isGenerated: true,
    }), 'owner', prisma);
    expect(prisma.conversation.update).toHaveBeenCalledWith({ where: { id }, data: { status: 'completed' } });
    expect(source).toEqual(original);
    expect(prisma.conversation.update.mock.invocationCallOrder[0]).toBeLessThan(catalog.submit.mock.invocationCallOrder[0]);
  });

  it.each([
    { creator_status: 'running' }, { producer_status: 'running' }, { producer_creator_id: 'stale-creator' },
    { examples: [] }, { producer_brief: { stale: true } }, { intent: 'find_existing' },
  ])('rejects unfinished or superseded output %s without freezing', async (changes) => {
    Object.assign(row, changes);
    await expect(service.submit(id, 'owner')).rejects.toMatchObject({ status: 409 });
    expect(prisma.conversation.update).not.toHaveBeenCalled();
    expect(catalog.submit).not.toHaveBeenCalled();
  });

  it('hides missing/foreign/deleted conversations and rejects current DEMO owner', async () => {
    prisma.$queryRaw.mockResolvedValueOnce([]);
    await expect(service.submit(id, 'foreign')).rejects.toMatchObject({ status: 404 });
    row.role = 'DEMO';
    await expect(service.submit(id, 'owner')).rejects.toMatchObject({ status: 403 });
    expect(catalog.submit).not.toHaveBeenCalled();
  });

  it('returns the existing owned projection on repeated submission', async () => {
    prisma.catalogEntry.findUnique.mockResolvedValue({ testId: 'result', authorId: 'owner' });
    catalog.findOwnById.mockResolvedValue({ id: 'result', catalogEntry: { status: 'validation' } });
    expect(await service.submit(id, 'owner')).toEqual({ id: 'result', catalogEntry: { status: 'validation' } });
    expect(catalog.submit).not.toHaveBeenCalled();
  });

  it('recovers the same outbox receipt while its projection is not available', async () => {
    prisma.catalogEntry.findUnique.mockResolvedValue({ testId: 'result', authorId: 'owner' });
    catalog.findOwnById.mockRejectedValue(new NotFoundException());
    prisma.outboxMessage.findFirst.mockResolvedValue({ id: 'same-operation' });
    expect(await service.submit(id, 'owner')).toEqual({ operationId: 'same-operation', aggregateId: 'result',
      aggregateType: 'test', status: 'queued', statusUrl: '/api/benchmark-operations/same-operation' });
  });

  it('passes the same locked transaction through the normal catalog submission', async () => {
    await service.submit(id, 'owner');
    expect(catalog.submit.mock.calls[0][2]).toBe(prisma);
  });

  it('leaves a failed submission retryable and does not create a local duplicate', async () => {
    catalog.submit.mockRejectedValueOnce(new Error('temporary failure'));
    await expect(service.submit(id, 'owner')).rejects.toThrow('temporary failure');
    expect(await service.submit(id, 'owner')).toEqual(receipt);
    expect(catalog.submit).toHaveBeenCalledTimes(2);
  });

  it('maps changed language using the current exact dictionary label', async () => {
    row = material({ language: 'English' });
    await service.submit(id, 'owner');
    expect(catalog.submit).toHaveBeenCalledWith(expect.objectContaining({ languageId: 'English' }), 'owner', prisma);
  });

  it('revalidates modalities when only the output format changed', async () => {
    row = material({ output_format: 'Новый формат ответа' });
    settings.getAll.mockResolvedValue({ ...settingsValue,
      parameters: { ...settingsValue.parameters, modalities: [] } });
    await expect(service.submit(id, 'owner')).rejects.toMatchObject({ status: 409,
      response: { error: { code: 'mapping_required' } } });
    expect(prisma.conversation.update).not.toHaveBeenCalled();
    expect(catalog.submit).not.toHaveBeenCalled();
  });

  it.each([{ language: 'Some unknown language' }, { scope: 'Something broad' }])('does not keep obsolete source IDs %s', async (changes) => {
    row = material(changes);
    await expect(service.submit(id, 'owner')).rejects.toMatchObject({ status: 409,
      response: { error: { code: 'mapping_required' } } });
    expect(prisma.conversation.update).not.toHaveBeenCalled();
    expect(catalog.submit).not.toHaveBeenCalled();
  });

  it('does not substitute a new unrecognized evaluation with old source metrics', async () => {
    row = material({ evaluation: 'Completely new scoring' });
    prisma.metricDefinition.findMany.mockResolvedValue([]);
    await expect(service.submit(id, 'owner')).rejects.toMatchObject({ status: 409 });
    expect(prisma.conversation.update).not.toHaveBeenCalled();
  });

  it.each(['requirements', 'hash', 'name'])('rejects changed accepted material: %s', async (field) => {
    if ('requirements' === field) row.agent_context.requirements.goal = 'Changed later';
    if ('hash' === field) row.request_hash = 'stale-hash';
    if ('name' === field) row.agent_context.benchmark_name = 'Changed later';
    await expect(service.submit(id, 'owner')).rejects.toMatchObject({ status: 409 });
    expect(catalog.submit).not.toHaveBeenCalled();
  });

  it('requires a distinct approved name before freezing the interview', async () => {
    row = material({}, source.name);
    await expect(service.submit(id, 'owner')).rejects.toMatchObject({ status: 409,
      response: { error: { code: 'result_name_required' } } });
    expect(prisma.conversation.update).not.toHaveBeenCalled();
  });

  it.each([null, '', '  ', 'null', 'None', 'undefined', 'Новый бенчмарк'])('submits an unnamed result with the public default instead of a technical value: %s', async (name) => {
    row = material({}, name);
    await expect(service.submit(id, 'owner')).resolves.toEqual(receipt);
    expect(catalog.submit).toHaveBeenCalledWith(expect.objectContaining({ name: 'Новый бенчмарк', nameEn: 'Новый бенчмарк' }), 'owner', prisma);
  });

  it('reports duplicate names before committing a doomed remote command', async () => {
    prisma.catalogTestProjection.findFirst.mockResolvedValue({ testId: 'other' });
    await expect(service.submit(id, 'owner')).rejects.toMatchObject({ status: 409 });
    expect(prisma.conversation.update).not.toHaveBeenCalled();
  });

  it('rejects empty task payloads rather than publishing source examples', async () => {
    row.examples = [{}] as typeof row.examples;
    await expect(service.submit(id, 'owner')).rejects.toMatchObject({ status: 409,
      response: { error: { code: 'invalid_production_result' } } });
    expect(catalog.submit).not.toHaveBeenCalled();
  });

  it('rejects a removed parent Benchmark before freezing the conversation', async () => {
    prisma.catalogBenchmarkProjection.findFirst.mockResolvedValue(null);
    await expect(service.submit(id, 'owner')).rejects.toMatchObject({ status: 409,
      response: { error: { code: 'parent_benchmark_unavailable' } } });
    expect(prisma.conversation.update).not.toHaveBeenCalled();
    expect(catalog.submit).not.toHaveBeenCalled();
  });

  it('executes the owned-current-Producer join and freeze against PostgreSQL', async () => {
    const db = new PGlite();
    try {
      await db.exec(`
        CREATE TABLE users (id text PRIMARY KEY, role text NOT NULL);
        CREATE TABLE conversations (id uuid PRIMARY KEY, user_id text NOT NULL, intent text,
          is_deleted boolean DEFAULT false, improvement_source jsonb, agent_context jsonb, status text DEFAULT 'active');
        CREATE TABLE benchmark_creator_jobs (id uuid PRIMARY KEY, interview_session_id text,
          status text, schema_version text, brief jsonb, num_tasks int, request_hash text);
        CREATE TABLE benchmark_producer_jobs (id uuid PRIMARY KEY, interview_session_id text,
          creator_job_id uuid, status text, brief jsonb, result jsonb);
        INSERT INTO users VALUES ('owner', 'USER');
      `);
      const jobId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
      await db.query('INSERT INTO conversations(id,user_id,intent,improvement_source,agent_context) VALUES ($1,$2,$3,$4::jsonb,$5::jsonb)',
        [id, 'owner', 'create_new', JSON.stringify(row.improvement_source), JSON.stringify(row.agent_context)]);
      await db.query('INSERT INTO benchmark_creator_jobs VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7)',
        [jobId, id, 'succeeded', row.schema_version, JSON.stringify(row.brief), row.num_tasks, row.request_hash]);
      await db.query('INSERT INTO benchmark_producer_jobs VALUES ($1,$2,$3,$4,$5::jsonb,$6::jsonb)',
        ['bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', id, jobId, 'succeeded',
          JSON.stringify(row.producer_brief), JSON.stringify({ examples: row.examples })]);
      const adapter = (connection: { query: PGlite['query'] }): unknown => ({
        ...prisma,
        $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
          const sql = Prisma.sql(strings, ...values);
          return (await connection.query(sql.text, sql.values)).rows;
        },
        conversation: { update: async () => connection.query('UPDATE conversations SET status=$1 WHERE id=$2', ['completed', id]) },
        $transaction: (work: (tx: unknown) => Promise<unknown>) => db.transaction((tx) => work(adapter(tx))),
      });
      const real = new ConversationResultService(adapter(db) as PrismaService,
        catalog as unknown as CatalogEntryService, settings as unknown as SettingsAggregateService,
        new BenchmarkJobsService(prisma as unknown as PrismaService));
      await expect(real.submit(id, 'foreign')).rejects.toMatchObject({ status: 404 });
      catalog.submit.mockRejectedValueOnce(new Error('Catalog validation failed'));
      await expect(real.submit(id, 'owner')).rejects.toThrow('Catalog validation failed');
      expect((await db.query('SELECT status FROM conversations')).rows).toEqual([{ status: 'active' }]);
      await expect(real.submit(id, 'owner')).resolves.toEqual(receipt);
      expect((await db.query('SELECT status FROM conversations')).rows).toEqual([{ status: 'completed' }]);
      await db.exec('UPDATE conversations SET is_deleted=true');
      await expect(real.submit(id, 'owner')).rejects.toMatchObject({ status: 404 });
      expect(catalog.submit).toHaveBeenCalledTimes(2);
    } finally {
      await db.close();
    }
  }, 60_000);
});
