import { randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import {
  BENCHMARK_MESSAGE_TYPES,
  BenchmarkSuiteSnapshotV1,
  BenchmarkTestSnapshotV1,
  parseBenchmarkIntegrationMessageV1,
} from '@/benchmark-service/contracts/benchmark-integration.v1';
import { BenchmarkCommandOutboxService } from '@/benchmark-service/integration/benchmark-command-outbox.service';
import { CatalogBenchmarkProjectionService } from '@/catalog/projection/catalog-benchmark-projection.service';
import { Role } from '@/common/enums/role.enum';
import { BenchmarkValidationStatus } from '@/generated/prisma/client';
import { KAFKA_TOPICS } from '@/kafka/kafka.constants';
import { PrismaService } from '@/prisma/prisma.service';
import { createAuthCookie, E2E_ORIGIN } from './support/auth';
import { createE2eApplication } from './support/create-e2e-application';

describe('Benchmark asynchronous writes (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let projection: CatalogBenchmarkProjectionService;
  let adminCookie: string;
  let superUserCookie: string;
  let userCookie: string;
  let offset = 0;
  const aggregateIds = new Set<string>();

  beforeAll(async () => {
    app = await createE2eApplication();
    prisma = app.get(PrismaService);
    projection = app.get(CatalogBenchmarkProjectionService);
    adminCookie = await createAuthCookie(app, Role.Admin);
    superUserCookie = await createAuthCookie(app, Role.SuperUser);
    userCookie = await createAuthCookie(app, Role.User);
  });

  beforeEach(async () => {
    await clearFixtures();
    offset = 0;
  });

  afterAll(async () => {
    await clearFixtures();
    await app.close();
  });

  it('queues the complete Suite lifecycle', async () => {
    const created = await mutate('post', '/api/benchmarks', adminCookie, {
      name: 'Remote write suite',
      nameEn: 'Remote write suite EN',
      description: 'Created through Kafka',
    }).expect(202);
    const suiteId = created.body.aggregateId as string;
    aggregateIds.add(suiteId);
    expect(created.body).toMatchObject({
      operationId: expect.any(String),
      aggregateId: suiteId,
      aggregateType: 'benchmark',
      status: 'queued',
      statusUrl: `/api/benchmark-operations/${created.body.operationId}`,
    });
    await expectCommand(created.body.operationId, {
      eventType: BENCHMARK_MESSAGE_TYPES.suiteCreateRequested,
      aggregateVersion: 1,
      data: {
        benchmarkId: suiteId,
        specification: {
          name: 'Remote write suite',
          description: 'Created through Kafka',
        },
      },
    });

    await applySnapshot(
      suiteSnapshot(suiteId, 1, {
        name: 'Remote write suite',
        description: 'Created through Kafka',
      }),
      created.body.operationId
    );
    await expectApplied(created.body.operationId);

    const updated = await mutate(
      'patch',
      `/api/benchmarks/${suiteId}`,
      adminCookie,
      { name: 'Remote write suite updated' }
    ).expect(202);
    await expectCommand(updated.body.operationId, {
      eventType: BENCHMARK_MESSAGE_TYPES.suiteUpdateRequested,
      aggregateVersion: 1,
      data: {
        benchmarkId: suiteId,
        expectedAggregateVersion: 1,
        specification: {
          name: 'Remote write suite updated',
          nameEn: 'Remote write suite EN',
          description: 'Created through Kafka',
        },
      },
    });
    await applySnapshot(
      suiteSnapshot(suiteId, 2, {
        name: 'Remote write suite updated',
        description: 'Created through Kafka',
      }),
      updated.body.operationId
    );

    const deleted = await mutate(
      'delete',
      `/api/benchmarks/${suiteId}`,
      superUserCookie
    ).expect(202);
    await expectCommand(deleted.body.operationId, {
      eventType: BENCHMARK_MESSAGE_TYPES.suiteDeleteRequested,
      aggregateVersion: 2,
      data: { benchmarkId: suiteId, expectedAggregateVersion: 2 },
    });
    await applyDeleted(suiteId, 3, deleted.body.operationId);

    const restored = await mutate(
      'post',
      `/api/benchmarks/${suiteId}/restore`,
      adminCookie
    ).expect(202);
    await expectCommand(restored.body.operationId, {
      eventType: BENCHMARK_MESSAGE_TYPES.suiteRestoreRequested,
      aggregateVersion: 3,
      data: { benchmarkId: suiteId, expectedAggregateVersion: 3 },
    });
    await applySnapshot(
      suiteSnapshot(suiteId, 4, {
        name: 'Remote write suite updated',
        description: 'Created through Kafka',
      }),
      restored.body.operationId
    );

    await request(app.getHttpServer())
      .get(`/api/benchmarks/${suiteId}`)
      .expect(200)
      .expect(({ body }) => {
        expect(body).toMatchObject({
          id: suiteId,
          name: 'Remote write suite updated',
        });
      });
  });

  it('round-trips text size through commands and projections, preserves omitted text, and explicitly clears it', async () => {
    const suiteId = randomUUID();
    aggregateIds.add(suiteId);
    await applySnapshot(suiteSnapshot(suiteId, 1));
    const body = { suiteId, name: 'Descriptive size', nameEn: 'Descriptive size', description: 'Custom size',
      metrics: ['remote-write-metric'],
      sizeInSamples: 120, sizeDescription: 'Другое: 120 + дополнительная закрытая часть',
      datasetSubsamples: [{ name: 'Part', nameEn: 'Part', sizeInSamples: 20, sizeDescription: 'Около 20' }],
    };
    for (const sizeDescription of [123, 'x'.repeat(2001)]) {
      await mutate('post', '/api/benchmark-tests', adminCookie, { ...body, sizeDescription }).expect(400);
      await mutate('post', '/api/benchmark-tests', adminCookie, {
        ...body, datasetSubsamples: [{ ...body.datasetSubsamples[0], sizeDescription }],
      }).expect(400);
    }
    const created = await mutate('post', '/api/benchmark-tests', adminCookie, body).expect(202);
    const testId = created.body.aggregateId as string;
    aggregateIds.add(testId);
    const queued = await command(created.body.operationId);
    if (queued.eventType !== BENCHMARK_MESSAGE_TYPES.testCreateRequested) throw new Error('Expected create');
    const initial = queued.data.specification;
    expect(initial).toMatchObject({
      sizeInSamples: 120, sizeDescription: body.sizeDescription,
      datasetSubsamples: [expect.objectContaining(body.datasetSubsamples[0])],
    });
    await applyTestSnapshot(testSnapshot(testId, 1, initial), created.body.operationId);
    await expect(prisma.catalogTestProjection.findUniqueOrThrow({ where: { testId } })).resolves.toMatchObject({
      sizeInSamples: 120, sizeDescription: body.sizeDescription,
    });
    await mutate('patch', `/api/catalog/entries/${testId}/moderation`, adminCookie, { status: 'published' }).expect(200);
    await request(app.getHttpServer()).get(`/api/benchmark-tests/${testId}`).expect(200)
      .expect(({ body: saved }) => expect(saved).toMatchObject({ sizeInSamples: 120, sizeDescription: body.sizeDescription }));
    const updated = await mutate('patch', `/api/benchmark-tests/${testId}`, adminCookie, { description: 'Unrelated edit' }).expect(202);
    const next = await command(updated.body.operationId);
    if (next.eventType !== BENCHMARK_MESSAGE_TYPES.testUpdateRequested) throw new Error('Expected update');
    expect(next.data.specification).toMatchObject({
      sizeInSamples: 120, sizeDescription: body.sizeDescription, datasetSubsamples: initial.datasetSubsamples,
    });
    await applyTestSnapshot(testSnapshot(testId, 2, next.data.specification), updated.body.operationId);
    const cleared = await mutate('patch', `/api/benchmark-tests/${testId}`, adminCookie, {
      sizeDescription: null,
      datasetSubsamples: initial.datasetSubsamples.map((part) => ({ ...part, sizeDescription: null })),
    }).expect(202);
    const clearCommand = await command(cleared.body.operationId);
    if (clearCommand.eventType !== BENCHMARK_MESSAGE_TYPES.testUpdateRequested) throw new Error('Expected update');
    expect(clearCommand.data.specification).toMatchObject({
      sizeInSamples: 120, sizeDescription: null,
      datasetSubsamples: [expect.objectContaining({ sizeInSamples: 20, sizeDescription: null })],
    });
    await applyTestSnapshot(testSnapshot(testId, 3, clearCommand.data.specification), cleared.body.operationId);
    await expect(prisma.catalogTestProjection.findUniqueOrThrow({ where: { testId } })).resolves.toMatchObject({
      sizeInSamples: 120, sizeDescription: null,
    });
    await request(app.getHttpServer()).get(`/api/benchmark-tests/${testId}`).expect(200)
      .expect(({ body: saved }) => expect(saved).toMatchObject({ sizeInSamples: 120, sizeDescription: null }));
  });

  it.each([undefined, false, true])('persists banking metadata %j on Admin creation without leaking it into the owner command', async isBanking => {
    const suiteId = randomUUID();
    aggregateIds.add(suiteId);
    await applySnapshot(suiteSnapshot(suiteId, 1));
    const body = { suiteId, name: 'Banking import', nameEn: 'Banking import', description: 'Imported row',
      metrics: ['remote-write-metric'], ...(isBanking === undefined ? {} : { isBanking }) };
    const created = await mutate('post', '/api/benchmark-tests', adminCookie, body).expect(202);
    const testId = created.body.aggregateId as string;
    aggregateIds.add(testId);
    expect(await prisma.catalogEntry.findUnique({ where: { testId } })).toMatchObject({ isBanking: isBanking ?? false });
    const queued = await command(created.body.operationId);
    if (queued.eventType !== BENCHMARK_MESSAGE_TYPES.testCreateRequested) throw new Error('Expected create');
    expect(queued.data.specification).not.toHaveProperty('isBanking');
    await applyTestSnapshot(testSnapshot(testId, 1, queued.data.specification), created.body.operationId);
    await mutate('patch', `/api/catalog/entries/${testId}/moderation`, adminCookie, { status: 'published' }).expect(200);
    await request(app.getHttpServer()).get(`/api/benchmark-tests/${testId}`).expect(200)
      .expect(({ body: saved }) => expect(saved).toMatchObject({ id: testId, isBanking: isBanking ?? false }));
    const updated = await mutate('patch', `/api/benchmark-tests/${testId}`, adminCookie, { description: 'Updated specification' }).expect(202);
    const next = await command(updated.body.operationId);
    if (next.eventType !== BENCHMARK_MESSAGE_TYPES.testUpdateRequested) throw new Error('Expected update');
    expect(next.data.specification).not.toHaveProperty('isBanking');
    await applyTestSnapshot(testSnapshot(testId, 2, next.data.specification), updated.body.operationId);
    await request(app.getHttpServer()).get(`/api/benchmark-tests/${testId}`).expect(200)
      .expect(({ body: saved }) => expect(saved.isBanking).toBe(isBanking ?? false));
    for (const value of [true, false, null]) {
      await mutate('patch', `/api/benchmark-tests/${testId}`, adminCookie, { isBanking: value }).expect(400);
      await mutate('post', '/api/catalog/submissions', userCookie, { ...body, name: 'User copy', isBanking: value }).expect(400);
    }
  });

  it('rejects malformed banking columns before creating any metadata or command', async () => {
    const suiteId = randomUUID();
    aggregateIds.add(suiteId);
    await applySnapshot(suiteSnapshot(suiteId, 1));
    const before = await prisma.catalogEntry.count();
    for (const isBanking of ['true', 'false', 1, 0, null]) {
      await mutate('post', '/api/benchmark-tests', adminCookie, {
        suiteId, name: 'Invalid bank column', nameEn: 'Invalid bank column', description: 'Invalid', isBanking,
      }).expect(400);
    }
    expect(await prisma.catalogEntry.count()).toBe(before);
    expect(await prisma.outboxMessage.count()).toBe(0);
  });

  it('rejects null Test fields before queuing and preserves omitted fields while accepting explicit clearing', async () => {
    const suiteId = randomUUID();
    aggregateIds.add(suiteId);
    await applySnapshot(suiteSnapshot(suiteId, 1));
    const body = {
      suiteId, name: 'Null boundary Test', nameEn: 'Null boundary Test EN',
      description: 'Must survive rejected patches',
      codebase: { name: 'implementation', url: 'https://example.test/code' },
      metrics: ['remote-write-metric'],
      examples: [{ input: 'question', output: 'answer' }],
      datasetSubsamples: [{ name: 'validation', nameEn: 'validation',
        examples: [{ input: 'nested question', output: 'nested answer' }] }],
    };
    const beforeCreate = await prisma.outboxMessage.count();
    await mutate('post', '/api/benchmark-tests', adminCookie, { ...body, examples: null }).expect(400);
    expect(await prisma.outboxMessage.count()).toBe(beforeCreate);
    const created = await mutate('post', '/api/benchmark-tests', adminCookie, body).expect(202);
    const testId = created.body.aggregateId as string;
    aggregateIds.add(testId);
    const initial = await command(created.body.operationId);
    if (BENCHMARK_MESSAGE_TYPES.testCreateRequested !== initial.eventType) throw new Error('Expected create');
    const specification = initial.data.specification;
    await applyTestSnapshot(testSnapshot(testId, 1, specification), created.body.operationId);
    const before = await prisma.catalogTestProjection.findUniqueOrThrow({ where: { testId } });
    const entries = await prisma.catalogEntry.findMany({ where: { testId } });
    const commands = await commandCount(testId);
    const nonNullableFields = [
      'suiteId', 'name', 'nameEn', 'description', 'descriptionEn', 'shortDescription',
      'taskDescription', 'instructions', 'instructionsEn', 'skills', 'abilityTags',
      'subGroupIds', 'abilityTaxonIds', 'domainIds', 'subdomainIds', 'modalityIds',
      'capabilityIds', 'metrics', 'examples', 'references', 'links', 'datasetSubsamples',
      'sizeInSamples', 'medianSampleSizeWords', 'requestLengthDist', 'responseLengthDist',
      'isGenerated', 'isDifficultyAutoCalculated', 'confidenceScore', 'humanBaseline',
      'confidentialityLevel', 'knowledgeLevel', 'importance', 'importanceComment',
      'contextFieldFormat', 'answerFieldFormat', 'evaluationLogic', 'humanBaselineNotes',
      'recommendedMetricsDescription', 'requiredGigaChatQualityLevel',
      'difficultyCalculationComment', 'gigaMetricsCodebaseUrl', 'gigaMetricAdapterName',
      'gigaMetricSetUrl', 'gigaMetricLaunchCommand', 'jiraTicketId',
    ];
    for (const field of nonNullableFields) {
      await mutate('post', '/api/benchmark-tests', adminCookie, { ...body, [field]: null }).expect(400);
      await mutate('patch', `/api/benchmark-tests/${testId}`, adminCookie, { [field]: null }).expect(400);
    }
    const subsample = specification.datasetSubsamples[0];
    const nestedNullCases: Record<string, unknown>[] = [];
    for (const field of [
      'skills', 'abilityTags', 'subGroupIds', 'abilityTaxonIds', 'domainIds',
      'subdomainIds', 'modalityIds', 'capabilityIds', 'metrics', 'examples',
      'references', 'links', 'datasetSubsamples',
    ]) nestedNullCases.push({ [field]: [null] });
    for (const field of [
      'id', 'name', 'nameEn', 'description', 'sizeInSamples', 'medianSampleSizeWords',
      'requestLengthDist', 'responseLengthDist', 'split', 'examples',
    ]) nestedNullCases.push({ datasetSubsamples: [{ ...subsample, [field]: null }] });
    nestedNullCases.push({ datasetSubsamples: [{ ...subsample, examples: [null] }] });
    for (const field of ['input', 'output', 'explanation']) {
      const example = { input: 'question', output: 'answer', [field]: null };
      nestedNullCases.push({ examples: [example] });
      nestedNullCases.push({ datasetSubsamples: [{ ...subsample, examples: [example] }] });
    }
    for (const field of ['name', 'url']) {
      nestedNullCases.push({ codebase: { ...body.codebase, [field]: null } });
    }
    for (const field of ['title', 'url']) {
      const reference = { title: 'Reference', url: 'https://example.test/reference', [field]: null };
      nestedNullCases.push({ references: [reference] });
      nestedNullCases.push({ links: [{ type: 'docs', ...reference }] });
    }
    nestedNullCases.push({ links: [{ type: null, title: 'Reference', url: 'https://example.test/reference' }] });
    for (const distribution of ['requestLengthDist', 'responseLengthDist']) {
      for (const field of ['min', 'median', 'max']) {
        const value = { min: 0, median: 1, max: 2, [field]: null };
        nestedNullCases.push({ [distribution]: value });
        nestedNullCases.push({ datasetSubsamples: [{ ...subsample, [distribution]: value }] });
      }
    }
    for (const invalid of nestedNullCases) {
      await mutate('post', '/api/benchmark-tests', adminCookie, { ...body, ...invalid }).expect(400);
      await mutate('patch', `/api/benchmark-tests/${testId}`, adminCookie, invalid).expect(400);
    }
    expect(await commandCount(testId)).toBe(commands);
    expect(await prisma.outboxMessage.count()).toBe(beforeCreate + 1);
    expect(await prisma.catalogTestProjection.findUniqueOrThrow({ where: { testId } })).toEqual(before);
    expect(await prisma.catalogEntry.findMany({ where: { testId } })).toEqual(entries);

    const updated = await mutate('patch', `/api/benchmark-tests/${testId}`, adminCookie, {
      codebase: null, macroGroupId: null, taskTypeId: null, languageId: null, difficultyId: null,
    }).expect(202);
    const update = await command(updated.body.operationId);
    if (BENCHMARK_MESSAGE_TYPES.testUpdateRequested !== update.eventType) throw new Error('Expected update');
    expect(update.data.specification).toEqual({ ...specification, codebase: null });
    await applyTestSnapshot(testSnapshot(testId, 2, update.data.specification), updated.body.operationId);

    const cleared = await mutate('patch', `/api/benchmark-tests/${testId}`, adminCookie, {
      examples: [], datasetSubsamples: [], skills: [], abilityTags: [],
      subGroupIds: [], abilityTaxonIds: [], domainIds: [], subdomainIds: [],
      modalityIds: [], capabilityIds: [], references: [], links: [],
      isGenerated: false, isDifficultyAutoCalculated: false, sizeInSamples: 0,
      confidenceScore: 0, humanBaseline: 0, descriptionEn: '',
    }).expect(202);
    await expectCommand(cleared.body.operationId, { data: { specification: {
      name: body.name, description: body.description, codebase: null,
      metricIds: specification.metricIds, examples: [], datasetSubsamples: [],
      skills: [], abilityTags: [], references: [], links: [],
      isGenerated: false, isDifficultyAutoCalculated: false, sizeInSamples: 0,
      confidenceScore: 0, humanBaseline: 0, descriptionEn: '',
    } } });
  });

  it('rejects null Suite names while keeping nullable descriptions and omitted fields', async () => {
    const suiteId = randomUUID();
    aggregateIds.add(suiteId);
    await applySnapshot(suiteSnapshot(suiteId, 1, { description: 'Original', descriptionEn: 'Original EN' }));
    const before = await prisma.catalogBenchmarkProjection.findUniqueOrThrow({ where: { benchmarkId: suiteId } });
    const commands = await commandCount(suiteId);
    for (const field of ['name', 'nameEn']) {
      await mutate('patch', `/api/benchmarks/${suiteId}`, adminCookie, { [field]: null }).expect(400);
    }
    expect(await commandCount(suiteId)).toBe(commands);
    expect(await prisma.catalogBenchmarkProjection.findUniqueOrThrow({ where: { benchmarkId: suiteId } })).toEqual(before);
    const cleared = await mutate('patch', `/api/benchmarks/${suiteId}`, adminCookie, { description: null }).expect(202);
    await expectCommand(cleared.body.operationId, { data: { specification: {
      name: before.name, nameEn: before.nameEn, description: null, descriptionEn: 'Original EN',
    } } });
  });

  it('queues Test writes atomically with Catalog state and preserves invariants', async () => {
    const suiteId = randomUUID();
    const clientSubsampleId = randomUUID();
    aggregateIds.add(suiteId);
    await prisma.catalogBenchmarkProjection.create({
      data: {
        benchmarkId: suiteId,
        aggregateVersion: 1,
        name: 'Remote Test suite',
        nameEn: 'Remote Test suite EN',
        sourceCreatedAt: new Date('2026-09-13T00:00:00.000Z'),
        sourceUpdatedAt: new Date('2026-09-13T00:00:00.000Z'),
      },
    });

    const created = await mutate('post', '/api/benchmark-tests', adminCookie, {
      suiteId,
      name: 'Remote Test',
      nameEn: 'Remote Test EN',
      description: 'Owned by benchmark-service',
      evaluationLogic: 'exact match',
      metrics: ['remote-write-metric'],
      datasetSubsamples: [
        {
          id: clientSubsampleId,
          name: 'validation',
          nameEn: 'validation',
          examples: [{ input: 'question', output: 'answer' }],
        },
      ],
    }).expect(202);
    const testId = created.body.aggregateId as string;
    aggregateIds.add(testId);
    const createCommand = await command(created.body.operationId);
    expect(createCommand).toMatchObject({
      eventType: BENCHMARK_MESSAGE_TYPES.testCreateRequested,
      aggregateType: 'test',
      aggregateVersion: 1,
      data: {
        testId,
        specification: {
          suiteId,
          evaluationLogic: 'exact match',
          metricIds: [expect.any(String)],
          datasetSubsamples: [
            {
              id: expect.any(String),
              name: 'validation',
              examples: [{ input: 'question', output: 'answer' }],
            },
          ],
        },
      },
    });
    if (
      createCommand.eventType !== BENCHMARK_MESSAGE_TYPES.testCreateRequested
    ) {
      throw new Error('Expected Test create command');
    }
    const createdSpecification = createCommand.data.specification;
    expect(createdSpecification.datasetSubsamples[0].id).not.toBe(
      clientSubsampleId
    );
    await expect(
      prisma.catalogEntry.findUnique({ where: { testId } })
    ).resolves.toMatchObject({ status: BenchmarkValidationStatus.validation });
    await applyTestSnapshot(
      testSnapshot(testId, 1, createdSpecification),
      created.body.operationId
    );

    const unknownSubsampleCommands = await commandCount(testId);
    await mutate('patch', `/api/benchmark-tests/${testId}`, adminCookie, {
      datasetSubsamples: [
        { id: randomUUID(), name: 'foreign', nameEn: 'foreign' },
      ],
    }).expect(400);
    await expect(commandCount(testId)).resolves.toBe(unknownSubsampleCommands);

    const updated = await mutate(
      'patch',
      `/api/benchmark-tests/${testId}`,
      adminCookie,
      { evaluationLogic: 'normalized exact match' }
    ).expect(202);
    const updateCommand = await command(updated.body.operationId);
    expect(updateCommand).toMatchObject({
      eventType: BENCHMARK_MESSAGE_TYPES.testUpdateRequested,
      aggregateVersion: 1,
      data: {
        expectedAggregateVersion: 1,
        specification: {
          evaluationLogic: 'normalized exact match',
          metricIds: createdSpecification.metricIds,
          datasetSubsamples: createdSpecification.datasetSubsamples,
        },
      },
    });
    if (
      updateCommand.eventType !== BENCHMARK_MESSAGE_TYPES.testUpdateRequested
    ) {
      throw new Error('Expected Test update command');
    }
    const retried = await mutate(
      'patch',
      `/api/benchmark-tests/${testId}`,
      adminCookie,
      { evaluationLogic: 'normalized exact match' }
    ).expect(202);
    expect(retried.body.operationId).toBe(updated.body.operationId);
    await mutate('patch', `/api/benchmark-tests/${testId}`, adminCookie, {
      evaluationLogic: 'a different pending change',
    }).expect(409);
    await applyTestSnapshot(
      testSnapshot(testId, 2, updateCommand.data.specification),
      updated.body.operationId
    );

    await prisma.catalogEntry.update({
      where: { testId },
      data: { status: BenchmarkValidationStatus.published },
    });
    const publishedCommands = await commandCount(testId);
    await mutate('patch', `/api/benchmark-tests/${testId}`, adminCookie, {
      metrics: [],
    }).expect(400);
    await expect(commandCount(testId)).resolves.toBe(publishedCommands);

    const deleted = await mutate(
      'delete',
      `/api/benchmark-tests/${testId}`,
      superUserCookie
    ).expect(202);
    await expectCommand(deleted.body.operationId, {
      eventType: BENCHMARK_MESSAGE_TYPES.testDeleteRequested,
      aggregateVersion: 2,
      data: { testId, expectedAggregateVersion: 2 },
    });
    await applyTestDeleted(testId, 3, deleted.body.operationId);

    const restored = await mutate(
      'post',
      `/api/benchmark-tests/${testId}/restore`,
      adminCookie
    ).expect(202);
    await expectCommand(restored.body.operationId, {
      eventType: BENCHMARK_MESSAGE_TYPES.testRestoreRequested,
      aggregateVersion: 3,
      data: { testId, expectedAggregateVersion: 3 },
    });
    await applyTestSnapshot(
      testSnapshot(testId, 4, updateCommand.data.specification),
      restored.body.operationId
    );

    await prisma.model.create({
      data: { id: 'remote-write-model', name: 'Remote write model' },
    });
    await mutate('post', '/api/metrics/results', adminCookie, {
      testId,
      metricId: createdSpecification.metricIds[0],
      modelId: 'remote-write-model',
      value: 0.9,
    }).expect(201);
    const commandsBeforeLockDelivery = await commandCount(testId);
    await mutate('delete', `/api/benchmark-tests/${testId}`, superUserCookie).expect(409);
    await expect(commandCount(testId)).resolves.toBe(commandsBeforeLockDelivery);

    await applyTestSnapshot({
      ...testSnapshot(testId, 5, updateCommand.data.specification),
      specificationLockedAt: '2026-09-13T05:00:00.000Z',
      specificationLockReason: 'metric_result_created',
    });
    const lockedCommands = await commandCount(testId);
    await mutate(
      'delete',
      `/api/benchmark-tests/${testId}`,
      superUserCookie
    ).expect(409);
    await expect(commandCount(testId)).resolves.toBe(lockedCommands);
  });

  it.each([false, true])('corrects metadata with existing results, retaining Test identity and result history (owner lock %s)', async locked => {
    const { testId, specification } = await projectedTestForResults(true);
    await mutate('post', '/api/metrics/results', adminCookie, {
      testId, metricId: specification.metricIds[0], modelId: 'remote-write-model', value: 0.9,
    }).expect(201);
    const resultBefore = await prisma.metricResult.findMany({ where: { testId } });
    const original = { ...testSnapshot(testId, 2, specification),
      ...(locked ? { specificationLockedAt: '2026-09-13T02:00:00.000Z', specificationLockReason: 'metric_result_created' } : {}) };
    const lockCommand = await prisma.outboxMessage.findFirstOrThrow({
      where: { aggregateId: testId, eventType: BENCHMARK_MESSAGE_TYPES.testSpecificationLockRequested },
    });
    await applyTestSnapshot(original, lockCommand.id);
    await mutate('patch', `/api/benchmark-tests/${testId}`, userCookie, { description: 'Unauthorized' }).expect(403);
    const response = await mutate('patch', `/api/benchmark-tests/${testId}`, adminCookie, {
      name: 'Corrected editorial name', description: 'Corrected card description',
      skills: ['Tax reporting'], abilityTags: ['Check factual accuracy'],
      references: [{ title: 'Corrected paper', url: 'https://example.test/corrected-paper' }],
      // A full form may send measured fields unchanged.
      sizeInSamples: specification.sizeInSamples, examples: specification.examples,
      requestLengthDist: specification.requestLengthDist, responseLengthDist: specification.responseLengthDist,
      metrics: ['remote-write-metric'],
    }).expect(202);
    expect(response.body.aggregateId).toBe(testId);
    const changed = await command(response.body.operationId);
    if (changed.eventType !== BENCHMARK_MESSAGE_TYPES.testUpdateRequested) throw Error('Expected Test update');
    expect(changed.data.specification).toMatchObject({ ...specification,
      name: 'Corrected editorial name', description: 'Corrected card description',
      skills: ['Tax reporting'], abilityTags: ['Check factual accuracy'],
      references: [{ title: 'Corrected paper', url: 'https://example.test/corrected-paper' }],
    });
    await applyTestSnapshot({ ...original, aggregateVersion: 3, specification: changed.data.specification }, response.body.operationId);
    await request(app.getHttpServer()).get(`/api/benchmark-tests/management/${testId}`).set('Cookie', adminCookie)
      .expect(200).expect(({ body }) => expect(body).toMatchObject({ id: testId, name: 'Corrected editorial name', specificationLocked: true }));
    expect(await prisma.metricResult.findMany({ where: { testId } })).toEqual(resultBefore);
    const beforeRejected = await commandCount(testId);
    for (const invalidChange of [{ instructions: null }, { sizeInSamples: -1 },
      { examples: [{ input: 'Different question', output: 123 }] }]) {
      await mutate('patch', `/api/benchmark-tests/${testId}`, adminCookie, { description: 'Must roll back', ...invalidChange })
        .expect(400);
    }
    await mutate('delete', `/api/benchmark-tests/${testId}`, superUserCookie).expect(409);
    expect(await commandCount(testId)).toBe(beforeRejected);
    expect(await prisma.metricResult.findMany({ where: { testId } })).toEqual(resultBefore);
    expect((await prisma.catalogTestProjection.findUniqueOrThrow({ where: { testId } })).snapshot).toEqual({
      ...original, aggregateVersion: 3, specification: changed.data.specification,
    });
  });

  it.each([false, true])('edits the complete measured Test without replacing its UUID or results (owner lock %s)', async locked => {
    const { testId, specification } = await projectedTestForResults(true);
    await mutate('post', '/api/metrics/results', adminCookie, {
      testId, metricId: specification.metricIds[0], modelId: 'remote-write-model', value: 0.9,
    }).expect(201);
    const results = await prisma.metricResult.findMany({ where: { testId } });
    const original = { ...testSnapshot(testId, 2, specification),
      ...(locked ? { specificationLockedAt: '2026-09-13T02:00:00.000Z', specificationLockReason: 'metric_result_created' } : {}) };
    const lockCommand = await prisma.outboxMessage.findFirstOrThrow({
      where: { aggregateId: testId, eventType: BENCHMARK_MESSAGE_TYPES.testSpecificationLockRequested },
    });
    await applyTestSnapshot(original, lockCommand.id);
    const suiteId = randomUUID();
    aggregateIds.add(suiteId);
    await applySnapshot(suiteSnapshot(suiteId, 1, { name: 'Reassigned suite', nameEn: 'Reassigned suite' }));
    const update = {
      suiteId, taskDescription: 'Corrected task', instructions: 'Corrected instructions', instructionsEn: 'Corrected EN',
      sizeInSamples: 498, sizeDescription: '498 tasks in the source benchmark', medianSampleSizeWords: 12,
      examples: [{ input: 'Source Q4 reference', output: '', explanation: 'Illustrative example' }],
      requestLengthDist: { min: 1, median: 12, max: 30 }, responseLengthDist: { min: 2, median: 8, max: 18 },
      codebase: { url: 'https://example.test/code' }, metrics: [],
      confidentialityLevel: 'К4', knowledgeLevel: 'L1', evaluationLogic: 'Corrected evaluation',
      humanBaseline: 0.95, gigaMetricLaunchCommand: 'python evaluate.py',
      datasetSubsamples: [{ name: 'Corrected part', nameEn: 'Corrected part', sizeInSamples: 20 }],
    };
    await mutate('patch', `/api/benchmark-tests/${testId}`, userCookie, update).expect(403);
    const countBefore = await commandCount(testId);
    for (const invalid of [{ examples: [{ input: 'Q', output: 123 }] }, { sizeInSamples: -1 },
      { languageId: randomUUID() }, { suiteId: randomUUID() },
      { datasetSubsamples: [{ id: randomUUID(), name: 'Foreign part', nameEn: 'Foreign part' }] }]) {
      await mutate('patch', `/api/benchmark-tests/${testId}`, adminCookie, { description: 'Must roll back', ...invalid }).expect(400);
    }
    expect(await commandCount(testId)).toBe(countBefore);
    const response = await mutate('patch', `/api/benchmark-tests/${testId}`, adminCookie, update).expect(202);
    expect(response.body.aggregateId).toBe(testId);
    const changed = await command(response.body.operationId);
    if (changed.eventType !== BENCHMARK_MESSAGE_TYPES.testUpdateRequested) throw Error('Expected Test update');
    const { metrics, datasetSubsamples: parts, ...fields } = update;
    expect(changed.data.specification.metricIds).toEqual(metrics);
    expect(changed.data.specification).toMatchObject({ ...fields, metricIds: [], datasetSubsamples: [expect.objectContaining(parts[0])] });
    const partId = changed.data.specification.datasetSubsamples[0].id;
    await applyTestSnapshot({ ...original, aggregateVersion: 3, specification: changed.data.specification }, response.body.operationId);
    await expectApplied(response.body.operationId);
    await request(app.getHttpServer()).get(`/api/benchmark-tests/management/${testId}`).set('Cookie', adminCookie)
      .expect(200).expect(({ body }) => expect(body).toMatchObject({ id: testId, ...fields, specificationLocked: true }));
    const cleared = await mutate('patch', `/api/benchmark-tests/${testId}`, adminCookie, {
      sizeInSamples: 0, sizeDescription: null, examples: [],
      datasetSubsamples: [{ ...changed.data.specification.datasetSubsamples[0], name: 'Renamed part' }],
    }).expect(202);
    const clearing = await command(cleared.body.operationId);
    if (clearing.eventType !== BENCHMARK_MESSAGE_TYPES.testUpdateRequested) throw Error('Expected Test update');
    expect(clearing.data.specification).toMatchObject({ sizeInSamples: 0, sizeDescription: null, examples: [],
      datasetSubsamples: [{ id: partId, name: 'Renamed part' }] });
    await applyTestSnapshot({ ...original, aggregateVersion: 4, specification: clearing.data.specification }, cleared.body.operationId);
    await mutate('delete', `/api/benchmark-tests/${testId}`, superUserCookie).expect(409);
    expect(await prisma.metricResult.findMany({ where: { testId } })).toEqual(results);
    expect((await prisma.catalogTestProjection.findUniqueOrThrow({ where: { testId } })).snapshot)
      .toEqual({ ...original, aggregateVersion: 4, specification: clearing.data.specification });
  });

  it('does not save a result against a Test with a queued or processing update', async () => {
    const { testId, specification } = await projectedTestForResults();
    const updated = await mutate('patch', `/api/benchmark-tests/${testId}`, adminCookie, {
      description: 'Pending specification change',
    }).expect(202);
    const result = {
      testId,
      metricId: specification.metricIds[0],
      modelId: 'remote-write-model',
      value: 0.9,
    };
    await mutate('post', '/api/metrics/results', adminCookie, result).expect(409);
    await prisma.outboxMessage.update({
      where: { id: updated.body.operationId },
      data: { publishedAt: new Date() },
    });
    await mutate('post', '/api/metrics/results', adminCookie, result).expect(409);
    await expect(prisma.metricResult.count({ where: { testId } })).resolves.toBe(0);

    await applyTestSnapshot(
      testSnapshot(testId, 2, { ...specification, description: 'Pending specification change' }),
      updated.body.operationId
    );
    await mutate('post', '/api/metrics/results', adminCookie, result).expect(201);
  });

  it.each(['patch', 'delete'] as const)('serializes a first result with a concurrent Test %s', async (method) => {
    const { testId, specification } = await projectedTestForResults();
    const [result, updated] = await Promise.all([
      mutate('post', '/api/metrics/results', adminCookie, {
        testId,
        metricId: specification.metricIds[0],
        modelId: 'remote-write-model',
        value: 0.9,
      }),
      mutate(method, `/api/benchmark-tests/${testId}`,
        'delete' === method ? superUserCookie : adminCookie,
        'patch' === method ? { instructions: 'Concurrent measured change' } : undefined),
    ]);
    const allowed = [[201, 409], [409, 202]];
    expect(allowed).toContainEqual([result.status, updated.status]);
    await expect(prisma.metricResult.count({ where: { testId } })).resolves.toBe(
      201 === result.status ? 1 : 0
    );
    await expect(commandCount(testId)).resolves.toBe(2);
  });

  it('cleans results atomically, waits for unlock, and permits deleting the same Test UUID', async () => {
    const { testId, specification } = await projectedTestForResults();
    const created = await mutate('post', '/api/metrics/results', adminCookie, {
      testId, metricId: specification.metricIds[0], modelId: 'remote-write-model', value: 0.9,
    }).expect(201);
    const lock = await prisma.outboxMessage.findFirstOrThrow({
      where: { aggregateId: testId, eventType: BENCHMARK_MESSAGE_TYPES.testSpecificationLockRequested },
    });
    await mutate('delete', `/api/metrics/results/${created.body.id}`, adminCookie).expect(409);
    await mutate('patch', `/api/benchmark-tests/${testId}`, adminCookie, { instructions: 'Wait for first-result lock' }).expect(409);
    await expect(prisma.metricResult.count({ where: { testId } })).resolves.toBe(1);
    await applyTestSnapshot({ ...testSnapshot(testId, 2, specification),
      specificationLockedAt: new Date().toISOString(), specificationLockReason: 'metric_result_created' }, lock.id);

    const edit = await mutate('patch', `/api/benchmark-tests/${testId}`, adminCookie, {
      instructions: 'Measured Test remains editable',
    }).expect(202);
    const editedSpec = { ...specification, instructions: 'Measured Test remains editable' };
    await applyTestSnapshot({ ...testSnapshot(testId, 3, editedSpec),
      specificationLockedAt: new Date().toISOString(), specificationLockReason: 'metric_result_created' }, edit.body.operationId);
    await expect(prisma.metricResult.count({ where: { testId } })).resolves.toBe(1);

    // Include hidden historical rows: their presence must prevent an early unlock.
    const hidden = await prisma.metricResult.create({ data: {
      testId, benchmarkId: specification.suiteId, metricId: specification.metricIds[0],
      modelId: 'remote-write-model', value: 0.8, sourceMode: 'legacy-hidden',
    } });
    const first = await mutate('delete', `/api/metrics/results/${created.body.id}`, adminCookie).expect(200);
    expect(first.body).toEqual({ deletedCount: 1, remainingResults: 1, unlockOperation: null });
    await mutate('delete', `/api/benchmark-tests/${testId}`, superUserCookie).expect(409);

    const last = await mutate('delete', `/api/metrics/results/${hidden.id}`, superUserCookie).expect(200);
    expect(last.body).toMatchObject({ deletedCount: 1, remainingResults: 0,
      unlockOperation: { aggregateId: testId, status: 'queued' } });
    const unlockId = last.body.unlockOperation.operationId as string;
    await expectCommand(unlockId, {
      eventType: BENCHMARK_MESSAGE_TYPES.testSpecificationUnlockRequested,
      data: { testId, reason: 'metric_results_deleted' },
    });
    await mutate('post', '/api/metrics/results', adminCookie, {
      testId, metricId: specification.metricIds[0], modelId: 'remote-write-model', value: 0.99,
    }).expect(409);
    await mutate('patch', `/api/benchmark-tests/${testId}`, adminCookie, { description: 'Wait for unlock' }).expect(409);
    await mutate('delete', `/api/benchmark-tests/${testId}`, superUserCookie).expect(409);
    await applyTestSnapshot(testSnapshot(testId, 4, editedSpec), unlockId);
    const deleted = await mutate('delete', `/api/benchmark-tests/${testId}`, superUserCookie).expect(202);
    await expectCommand(deleted.body.operationId, {
      eventType: BENCHMARK_MESSAGE_TYPES.testDeleteRequested,
      data: { testId, expectedAggregateVersion: 4 },
    });
  });

  it('acknowledges an empty cleanup even when the unlock snapshot has the same version', async () => {
    const { testId, specification } = await projectedTestForResults();
    const cleanup = await mutate('delete', `/api/metrics/tests/${testId}/results`, adminCookie).expect(200);
    expect(cleanup.body).toMatchObject({ deletedCount: 0, remainingResults: 0 });
    await applyTestSnapshot(testSnapshot(testId, 1, specification), cleanup.body.unlockOperation.operationId);
    const repeated = await mutate('delete', `/api/metrics/tests/${testId}/results`, adminCookie).expect(200);
    expect(repeated.body.unlockOperation.operationId).not.toBe(cleanup.body.unlockOperation.operationId);
    await applyTestSnapshot(testSnapshot(testId, 1, specification), repeated.body.unlockOperation.operationId);
  });

  it('rolls back result deletion when saving the unlock command fails', async () => {
    const { testId, specification } = await projectedTestForResults();
    const result = await prisma.metricResult.create({ data: {
      testId, benchmarkId: specification.suiteId, metricId: specification.metricIds[0],
      modelId: 'remote-write-model', value: 0.9,
    } });
    const countBefore = await commandCount(testId);
    const enqueue = jest.spyOn(app.get(BenchmarkCommandOutboxService), 'testSpecificationUnlocked')
      .mockRejectedValueOnce(new Error('Simulated outbox write failure'));
    try {
      await mutate('delete', `/api/metrics/results/${result.id}`, adminCookie).expect(500);
      expect(await prisma.metricResult.findUnique({ where: { id: result.id } })).not.toBeNull();
      expect(await commandCount(testId)).toBe(countBefore);
    } finally {
      enqueue.mockRestore();
    }
  });

  it('serializes concurrent result creation with last-result cleanup', async () => {
    const { testId, specification } = await projectedTestForResults();
    const result = await prisma.metricResult.create({ data: {
      testId, benchmarkId: specification.suiteId, metricId: specification.metricIds[0],
      modelId: 'remote-write-model', value: 0.9,
    } });
    const [created, deleted] = await Promise.all([
      mutate('post', '/api/metrics/results', adminCookie, {
        testId, metricId: specification.metricIds[0], modelId: 'remote-write-model', value: 0.8,
      }),
      mutate('delete', `/api/metrics/results/${result.id}`, adminCookie),
    ]);
    expect(deleted.status).toBe(200);
    expect([201, 409]).toContain(created.status);
    const remaining = 201 === created.status ? 1 : 0;
    expect(deleted.body.remainingResults).toBe(remaining);
    expect(await prisma.metricResult.count({ where: { testId } })).toBe(remaining);
    expect(null === deleted.body.unlockOperation).toBe(remaining > 0);
  });

  it('allows a corrected request after rejection without reusing the old failure', async () => {
    const suiteId = randomUUID();
    aggregateIds.add(suiteId);
    await applySnapshot(suiteSnapshot(suiteId, 1));

    const failed = await mutate('patch', `/api/benchmarks/${suiteId}`, adminCookie, {
      name: 'Conflicting name',
    }).expect(202);
    await projection.apply(
      {
        eventId: randomUUID(),
        eventType: BENCHMARK_MESSAGE_TYPES.commandRejected,
        eventVersion: 1,
        occurredAt: new Date().toISOString(),
        correlationId: randomUUID(),
        causationId: failed.body.operationId,
        producer: 'benchmark-service',
        aggregateType: 'benchmark',
        aggregateId: suiteId,
        aggregateVersion: 1,
        data: {
          commandEventId: failed.body.operationId,
          reasonCode: 'BENCHMARK_NAME_CONFLICT',
          statusCode: 409,
          message: 'Benchmark with this name already exists',
        },
      },
      metadata()
    );

    const corrected = await mutate('patch', `/api/benchmarks/${suiteId}`, adminCookie, {
      name: 'Available name',
    }).expect(202);
    expect(corrected.body.operationId).not.toBe(failed.body.operationId);
    const repeated = await mutate('patch', `/api/benchmarks/${suiteId}`, adminCookie, {
      name: 'Available name',
    }).expect(202);
    expect(repeated.body.operationId).toBe(corrected.body.operationId);
    await expectCommand(corrected.body.operationId, {
      aggregateVersion: 1,
      data: { specification: { name: 'Available name' } },
    });
    await applySnapshot(
      suiteSnapshot(suiteId, 2, { name: 'Available name' }),
      corrected.body.operationId
    );
    await request(app.getHttpServer())
      .get(`/api/benchmark-operations/${failed.body.operationId}`)
      .set('Cookie', adminCookie)
      .expect(200)
      .expect(({ body }) => expect(body.status).toBe('rejected'));
    await expect(commandCount(suiteId)).resolves.toBe(2);
  });

  it('removes a provisional CatalogEntry when Test creation is rejected', async () => {
    const suiteId = randomUUID();
    aggregateIds.add(suiteId);
    await prisma.catalogBenchmarkProjection.create({
      data: {
        benchmarkId: suiteId,
        aggregateVersion: 1,
        name: 'Rejection suite',
        nameEn: 'Rejection suite EN',
        sourceCreatedAt: new Date('2026-09-13T00:00:00.000Z'),
        sourceUpdatedAt: new Date('2026-09-13T00:00:00.000Z'),
      },
    });
    const created = await mutate('post', '/api/catalog/submissions', userCookie, {
      suiteId,
      name: 'Conflicting Test',
      nameEn: 'Conflicting Test EN',
      description: 'Will be rejected by the source service',
      metrics: ['remote-write-metric'],
    }).expect(202);
    const testId = created.body.aggregateId as string;
    aggregateIds.add(testId);
    await expect(
      prisma.catalogEntry.findUnique({ where: { testId } })
    ).resolves.not.toBeNull();
    const metric = await prisma.metricDefinition.findUniqueOrThrow({
      where: { name: 'remote-write-metric' },
    });
    await mutate('delete', `/api/metrics/${metric.id}`, adminCookie).expect(409);
    await mutate('delete', `/api/metrics/${metric.id.toUpperCase()}`, adminCookie).expect(409);

    const responseEventId = randomUUID();
    await projection.apply(
      {
        eventId: responseEventId,
        eventType: BENCHMARK_MESSAGE_TYPES.commandRejected,
        eventVersion: 1,
        occurredAt: '2026-09-13T01:00:00.000Z',
        correlationId: randomUUID(),
        causationId: created.body.operationId,
        producer: 'benchmark-service',
        aggregateType: 'test',
        aggregateId: testId,
        aggregateVersion: 1,
        data: {
          commandEventId: created.body.operationId,
          reasonCode: 'TEST_NAME_CONFLICT',
          message: 'Test with this name already exists',
        },
      },
      metadata()
    );

    await expect(
      prisma.catalogEntry.findUnique({ where: { testId } })
    ).resolves.toBeNull();
    await mutate('delete', `/api/metrics/${metric.id}`, adminCookie).expect(204);
    await request(app.getHttpServer())
      .get(`/api/benchmark-operations/${created.body.operationId}`)
      .set('Cookie', userCookie)
      .expect(200)
      .expect(({ body }) => {
        expect(body).toMatchObject({
          status: 'rejected',
          reasonCode: 'TEST_NAME_CONFLICT',
        });
      });
  });

  function mutate(
    method: 'post' | 'patch' | 'delete',
    path: string,
    cookie: string,
    body?: object
  ) {
    const call = request(app.getHttpServer())[method](path)
      .set('Cookie', cookie)
      .set('Origin', E2E_ORIGIN);
    return body ? call.send(body) : call;
  }

  async function projectedTestForResults(withDocumentation = false) {
    const suiteId = randomUUID();
    aggregateIds.add(suiteId);
    await applySnapshot(suiteSnapshot(suiteId, 1));
    const created = await mutate('post', '/api/benchmark-tests', adminCookie, {
      suiteId,
      name: 'Result boundary Test',
      nameEn: 'Result boundary Test EN',
      description: 'Test for first result concurrency',
      ...(withDocumentation ? { sizeInSamples: 10, examples: [{ input: 'Existing question', output: 'Existing answer' }] } : {}),
      metrics: ['remote-write-metric'],
    }).expect(202);
    const testId = created.body.aggregateId as string;
    aggregateIds.add(testId);
    const createCommand = await command(created.body.operationId);
    if (BENCHMARK_MESSAGE_TYPES.testCreateRequested !== createCommand.eventType) {
      throw new Error('Expected Test create command');
    }
    const specification = createCommand.data.specification;
    await applyTestSnapshot(testSnapshot(testId, 1, specification), created.body.operationId);
    await prisma.model.create({
      data: { id: 'remote-write-model', name: 'Remote write model' },
    });
    return { testId, specification };
  }

  async function expectCommand(
    operationId: string,
    expected: object
  ): Promise<void> {
    const command = await prisma.outboxMessage.findUniqueOrThrow({
      where: { id: operationId },
    });
    expect(command).toMatchObject({
      topic: KAFKA_TOPICS.benchmarkCommands,
      publishedAt: null,
    });
    expect(command.payload).toMatchObject(expected);
  }

  async function command(operationId: string) {
    const row = await prisma.outboxMessage.findUniqueOrThrow({
      where: { id: operationId },
      select: { payload: true },
    });
    return parseBenchmarkIntegrationMessageV1(row.payload);
  }

  function commandCount(aggregateId: string): Promise<number> {
    return prisma.outboxMessage.count({
      where: { aggregateId, topic: KAFKA_TOPICS.benchmarkCommands },
    });
  }

  async function expectApplied(operationId: string): Promise<void> {
    await request(app.getHttpServer())
      .get(`/api/benchmark-operations/${operationId}`)
      .set('Cookie', adminCookie)
      .expect(200)
      .expect(({ body }) => expect(body.status).toBe('applied'));
  }

  async function applySnapshot(
    value: BenchmarkSuiteSnapshotV1,
    causationId: string | null = null
  ): Promise<void> {
    await projection.apply(
      {
        eventId: randomUUID(),
        eventType: BENCHMARK_MESSAGE_TYPES.suiteSnapshot,
        eventVersion: 1,
        occurredAt: value.updatedAt,
        correlationId: randomUUID(),
        causationId,
        producer: 'benchmark-service',
        aggregateType: 'benchmark',
        aggregateId: value.id,
        aggregateVersion: value.aggregateVersion,
        data: { benchmark: value },
      },
      metadata()
    );
    if (causationId) await expectApplied(causationId);
  }

  async function applyTestSnapshot(
    value: BenchmarkTestSnapshotV1,
    causationId: string | null = null
  ): Promise<void> {
    await projection.apply(
      {
        eventId: randomUUID(),
        eventType: BENCHMARK_MESSAGE_TYPES.testSnapshot,
        eventVersion: 1,
        occurredAt: value.updatedAt,
        correlationId: randomUUID(),
        causationId,
        producer: 'benchmark-service',
        aggregateType: 'test',
        aggregateId: value.id,
        aggregateVersion: value.aggregateVersion,
        data: { test: value },
      },
      metadata()
    );
    if (causationId) await expectApplied(causationId);
  }

  async function applyTestDeleted(
    testId: string,
    aggregateVersion: number,
    causationId: string
  ): Promise<void> {
    const deletedAt = '2026-09-13T03:00:00.000Z';
    await projection.apply(
      {
        eventId: randomUUID(),
        eventType: BENCHMARK_MESSAGE_TYPES.testDeleted,
        eventVersion: 1,
        occurredAt: deletedAt,
        correlationId: randomUUID(),
        causationId,
        producer: 'benchmark-service',
        aggregateType: 'test',
        aggregateId: testId,
        aggregateVersion,
        data: { testId, deletedAt },
      },
      metadata()
    );
    await expectApplied(causationId);
  }

  async function applyDeleted(
    suiteId: string,
    aggregateVersion: number,
    causationId: string
  ): Promise<void> {
    const deletedAt = '2026-09-13T03:00:00.000Z';
    await projection.apply(
      {
        eventId: randomUUID(),
        eventType: BENCHMARK_MESSAGE_TYPES.suiteDeleted,
        eventVersion: 1,
        occurredAt: deletedAt,
        correlationId: randomUUID(),
        causationId,
        producer: 'benchmark-service',
        aggregateType: 'benchmark',
        aggregateId: suiteId,
        aggregateVersion,
        data: { benchmarkId: suiteId, deletedAt },
      },
      metadata()
    );
    await expectApplied(causationId);
  }

  function metadata() {
    return {
      topic: KAFKA_TOPICS.benchmarkEvents,
      partition: 0,
      offset: String(offset++),
    };
  }

  async function clearFixtures(): Promise<void> {
    if (!aggregateIds.size) return;
    const ids = [...aggregateIds];
    await prisma.benchmarkCommandActor.deleteMany();
    await prisma.benchmarkSearchDocument.deleteMany({
      where: { benchmarkTestId: { in: ids } },
    });
    await prisma.catalogEntry.deleteMany({ where: { testId: { in: ids } } });
    await prisma.metricResult.deleteMany({ where: { testId: { in: ids } } });
    await prisma.benchmarkCommandOutcome.deleteMany({
      where: { aggregateId: { in: ids } },
    });
    await prisma.outboxMessage.deleteMany({
      where: { aggregateId: { in: ids } },
    });
    await prisma.inboxMessage.deleteMany({
      where: { aggregateId: { in: ids } },
    });
    await prisma.catalogTestProjection.deleteMany({
      where: { testId: { in: ids } },
    });
    await prisma.catalogBenchmarkProjection.deleteMany({
      where: { benchmarkId: { in: ids } },
    });
    await prisma.metricDefinition.deleteMany({
      where: { name: 'remote-write-metric' },
    });
    await prisma.model.deleteMany({ where: { id: 'remote-write-model' } });
    aggregateIds.clear();
  }
});

function suiteSnapshot(
  id: string,
  aggregateVersion: number,
  overrides: Partial<BenchmarkSuiteSnapshotV1> = {}
): BenchmarkSuiteSnapshotV1 {
  return {
    id,
    aggregateVersion,
    name: 'Remote write suite',
    nameEn: 'Remote write suite EN',
    createdAt: '2026-09-13T00:00:00.000Z',
    updatedAt: `2026-09-13T0${aggregateVersion}:00:00.000Z`,
    deletedAt: null,
    ...overrides,
  };
}

function testSnapshot(
  id: string,
  aggregateVersion: number,
  specification: BenchmarkTestSnapshotV1['specification']
): BenchmarkTestSnapshotV1 {
  return {
    id,
    aggregateVersion,
    specification,
    specificationLockedAt: null,
    specificationLockReason: null,
    createdAt: '2026-09-13T00:00:00.000Z',
    updatedAt: `2026-09-13T0${aggregateVersion}:00:00.000Z`,
    deletedAt: null,
  };
}
