import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import request from 'supertest';
import { BenchmarkCommandOutboxService } from '@/benchmark-service/integration/benchmark-command-outbox.service';
import { Role } from '@/common/enums/role.enum';
import { ConversationImprovementService } from '@/conversations/conversation-improvement.service';
import { ConversationsService } from '@/conversations/conversations.service';
import { stableStringify } from '@/generation/job-contract';
import { PrismaService } from '@/prisma/prisma.service';
import { createAuthCookie, E2E_ORIGIN } from './support/auth';
import { createE2eApplication } from './support/create-e2e-application';

describe('Improvement result publication through actual CatalogEntry/outbox (PostgreSQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let conversations: ConversationsService;
  let cookie: string;
  const id = randomUUID();
  const suiteId = randomUUID();
  const testId = randomUUID();
  const languageId = randomUUID();
  const difficultyId = randomUUID();
  const domainId = randomUUID();
  const owner = '00000000-0000-4000-8000-000000000001';
  const language = `Русский ${id}`;
  const difficulty = `Средний ${id}`;
  const domain = `Налоги ${id}`;
  const serviceToken = 'local-only-factory-integration-token';
  const headers = { Authorization: `Bearer ${serviceToken}` };

  beforeAll(async () => {
    app = await createE2eApplication();
    prisma = app.get(PrismaService);
    conversations = app.get(ConversationsService);
    cookie = await createAuthCookie(app, Role.User);
    app.get(ConfigService).set('agent.apiKey', serviceToken);
    await prisma.dictLanguage.create({ data: { id: languageId, name: language, nameEn: language } });
    await prisma.dictDifficulty.create({ data: { id: difficultyId, name: difficulty, nameEn: difficulty } });
    await prisma.dictDomain.create({ data: { id: domainId, name: domain, nameEn: domain } });
    await prisma.catalogBenchmarkProjection.create({ data: {
      benchmarkId: suiteId, aggregateVersion: 1, name: 'Result suite', nameEn: 'Result suite',
      sourceCreatedAt: new Date(), sourceUpdatedAt: new Date(),
    } });
    const snapshot = { id: testId, aggregateVersion: 7, specification: {
      suiteId, name: 'Source Test', nameEn: 'Source Test', description: 'Проверка фактических знаний модели о налогах',
      subGroupIds: [], abilityTaxonIds: [], modalityIds: [], capabilityIds: [], domainIds: [domainId], subdomainIds: [],
      languageId, difficultyId,
      contextFieldFormat: 'Вопрос с вариантами', answerFieldFormat: '4 варианта, один правильный', evaluationLogic: 'Accuracy',
      abilityTags: [], skills: [], metricIds: [], examples: [{ input: 'Original task', output: 'Original answer' }],
      datasetSubsamples: [], references: [], links: [], sizeInSamples: 10000, medianSampleSizeWords: 10,
      requestLengthDist: { min: 1, median: 2, max: 3 }, responseLengthDist: { min: 1, median: 2, max: 3 },
      isDifficultyAutoCalculated: false, isGenerated: false,
    }, specificationLockedAt: null, specificationLockReason: null,
    createdAt: '2026-10-01T00:00:00.000Z', updatedAt: '2026-10-01T00:00:00.000Z', deletedAt: null };
    await prisma.catalogTestProjection.create({ data: {
      testId, benchmarkId: suiteId, aggregateVersion: 7, name: 'Source Test', nameEn: 'Source Test',
      snapshot, sourceCreatedAt: new Date(), sourceUpdatedAt: new Date(), languageId, difficultyId, domainIds: [domainId],
    } });
    await prisma.catalogEntry.create({ data: { testId, status: 'published' } });
  });

  afterAll(async () => {
    if (!prisma) { await app?.close(); return; }
    conversations.closeSession(id);
    const entry = await prisma.catalogEntry.findUnique({ where: { sourceConversationId: id } });
    if (entry) {
      const commands = await prisma.outboxMessage.findMany({ where: { aggregateId: entry.testId }, select: { id: true } });
      await prisma.benchmarkCommandActor.deleteMany({ where: { commandEventId: { in: commands.map((command) => command.id) } } });
      await prisma.outboxMessage.deleteMany({ where: { aggregateId: entry.testId } });
      await prisma.catalogEntry.delete({ where: { sourceConversationId: id } });
    }
    await prisma.$executeRaw`DELETE FROM benchmark_producer_jobs WHERE interview_session_id = ${id}`;
    await prisma.$executeRaw`DELETE FROM benchmark_creator_jobs WHERE interview_session_id = ${id}`;
    await prisma.conversation.deleteMany({ where: { id } });
    await prisma.catalogEntry.deleteMany({ where: { testId } });
    await prisma.catalogTestProjection.deleteMany({ where: { testId } });
    await prisma.catalogBenchmarkProjection.deleteMany({ where: { benchmarkId: suiteId } });
    await prisma.dictLanguage.delete({ where: { id: languageId } });
    await prisma.dictDifficulty.delete({ where: { id: difficultyId } });
    await prisma.dictDomain.delete({ where: { id: domainId } });
    await app.close();
  });

  it('publishes current generated tasks once, returns the durable receipt and preserves the original', async () => {
    await app.get(ConversationImprovementService).create(owner, testId, id);
    const original = await prisma.catalogTestProjection.findUniqueOrThrow({ where: { testId } });
    const source = (await conversations.getAgentContext(id)).workflow!.source;
    let creatorJobId: string;
    if (process.env.FACTORY_SMOKE_SCRIPT) {
      // Explicit local cross-repository run; backend CI does not depend on Python.
      const result = await promisify(execFile)(process.env.FACTORY_SMOKE_PYTHON!, [process.env.FACTORY_SMOKE_SCRIPT], {
        cwd: process.env.FACTORY_SMOKE_CWD, env: { ...process.env,
          FACTORY_SMOKE_URL: `${await app.getUrl()}/api`, FACTORY_SMOKE_SESSION: id, FACTORY_SMOKE_TOKEN: serviceToken },
      });
      creatorJobId = (JSON.parse(result.stdout) as { creatorJobId: string }).creatorJobId;
    } else {
      const requirements = { ...source.specification, task_count: '2' };
      const name = `Улучшенный тест ${id}`;
      const delta = 'Улучшить понятность, остальные свойства сохранить';
      const confirmation = { revision: '', requirements, benchmark_name: name, delta, confirmed: true };
      confirmation.revision = createHash('sha256').update(stableStringify({ conversationId: id,
        sourceTestId: testId, sourceRevision: source.revision, requirements, benchmark_name: name, delta })).digest('hex');
      const brief = { schema_version: '1.0', decision: { type: 'find_weaknesses' }, evaluation_target: { type: 'model' },
        task_context: { real_world_tasks: requirements.goal }, quality_requirements: { critical_failures: [] },
        taxonomy: { macro_group_codes: ['knowledge'], knowledge_level: 'L2' },
        test: { languages: ['ru'], difficulty: 'university', output_format: 'mcqa' } };
      await conversations.updateAgentContext(id, { requirements, benchmark_name: name,
        modification: { sourceTestId: testId, sourceRevision: source.revision, delta, confirmation },
        inventor_operation: { prepared_brief: { brief, num_tasks: 2 } } });
      const accepted = await request(app.getHttpServer()).post('/api/internal/v1/benchmark-jobs').set(headers)
        .send({ interview_session_id: id, schema_version: '1.0', brief, num_tasks: 2 }).expect(201);
      creatorJobId = accepted.body.creator_job_id;
    }
    const creator = await request(app.getHttpServer()).post('/api/internal/v1/benchmark-jobs/claim').set(headers).send({}).expect(200);
    expect(creator.body.job.job_id).toBe(creatorJobId);
    const seeds = [{ question: 'New seed question', choices: ['Yes', 'No'], correct_answer: 'A' }];
    await request(app.getHttpServer()).post(`/api/internal/v1/benchmark-jobs/${creatorJobId}/complete`).set(headers)
      .send({ lease_token: creator.body.job.lease_token,
        result: { status: 'succeeded', source: 'evolution', dataset_type: 'mcqa', examples: seeds } }).expect(200);
    expect((await prisma.conversation.findUniqueOrThrow({ where: { id } })).status).toBe('active');
    await request(app.getHttpServer()).post('/api/internal/v1/production-jobs').set(headers)
      .send({ interview_session_id: id, creator_job_id: creatorJobId, numTasks: 2 }).expect(201);
    const producer = await request(app.getHttpServer()).post('/api/internal/v1/production-jobs/claim').set(headers).send({}).expect(200);
    const produced = [{ question: 'Produced question', choices: ['Option one', 'Option two'], correct_answer: 'B', solution: 'Actual explanation' }];
    await request(app.getHttpServer()).post(`/api/internal/v1/production-jobs/${producer.body.job.job_id}/complete`).set(headers)
      .send({ lease_token: producer.body.job.lease_token, result: { status: 'succeeded', source: 'producer', examples: produced } }).expect(200);
    // Dictionary validation runs in the same transaction as the completed
    // transition. A local failure must leave the interview editable and retryable.
    await prisma.dictLanguage.update({ where: { id: languageId }, data: { deletedAt: new Date() } });
    try {
      await request(app.getHttpServer()).post(`/api/conversations/${id}/result`)
        .set('Cookie', cookie).set('Origin', E2E_ORIGIN).expect(400);
      expect((await prisma.conversation.findUniqueOrThrow({ where: { id } })).status).toBe('active');
      expect(await prisma.catalogEntry.findUnique({ where: { sourceConversationId: id } })).toBeNull();
    } finally {
      await prisma.dictLanguage.update({ where: { id: languageId }, data: { deletedAt: null } });
    }
    const enqueue = jest.spyOn(app.get(BenchmarkCommandOutboxService), 'requestTestCreate')
      .mockRejectedValueOnce(new Error('Injected local outbox storage failure'));
    try {
      await request(app.getHttpServer()).post(`/api/conversations/${id}/result`)
        .set('Cookie', cookie).set('Origin', E2E_ORIGIN).expect(500);
      expect((await prisma.conversation.findUniqueOrThrow({ where: { id } })).status).toBe('active');
      expect(await prisma.catalogEntry.findUnique({ where: { sourceConversationId: id } })).toBeNull();
    } finally {
      enqueue.mockRestore();
    }
    const results = await Promise.all([1, 2].map(() => request(app.getHttpServer()).post(`/api/conversations/${id}/result`)
      .set('Cookie', cookie).set('Origin', E2E_ORIGIN).expect(202)));
    expect(results[0].body).toEqual(results[1].body);
    const newTestId = results[0].body.aggregateId as string;
    expect(newTestId).not.toBe(testId);
    const entry = await prisma.catalogEntry.findUniqueOrThrow({ where: { sourceConversationId: id } });
    expect(entry).toMatchObject({ testId: newTestId, authorId: owner, status: 'validation' });
    expect(await prisma.catalogEntry.count({ where: { sourceConversationId: id } })).toBe(1);
    const command = await prisma.outboxMessage.findUniqueOrThrow({ where: { id: results[0].body.operationId } });
    const payload = command.payload as { data: { specification: Record<string, unknown> } };
    expect(payload.data.specification).toMatchObject({ suiteId, languageId, difficultyId, domainIds: [domainId],
      sizeInSamples: 1, isGenerated: true, codebase: null, links: [],
      examples: [{ input: 'Produced question\nA. Option one\nB. Option two', output: 'B', explanation: 'Actual explanation' }],
    });
    expect(await prisma.outboxMessage.count({ where: { aggregateId: newTestId } })).toBe(1);
    expect((await prisma.conversation.findUniqueOrThrow({ where: { id } })).status).toBe('completed');
    expect(await prisma.catalogTestProjection.findUniqueOrThrow({ where: { testId } })).toEqual(original);
    const detail = await request(app.getHttpServer()).get(`/api/conversations/${id}`).set('Cookie', cookie).expect(200);
    expect(detail.body.resultTestId).toBe(newTestId);
  }, 60_000);
});
