import { randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { BENCHMARK_MESSAGE_TYPES, parseBenchmarkIntegrationMessageV1 } from '@/benchmark-service/contracts/benchmark-integration.v1';
import { CatalogBenchmarkProjectionService } from '@/catalog/projection/catalog-benchmark-projection.service';
import { Role } from '@/common/enums/role.enum';
import { ExternalBenchmarkTestsService } from '@/external-api/benchmark-tests/external-benchmark-tests.service';
import { PrismaService } from '@/prisma/prisma.service';
import { createAuthCookie, E2E_ORIGIN } from './support/auth';
import { createE2eApplication } from './support/create-e2e-application';

describe('Approved taxonomy imports and filters (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const suiteId = randomUUID();
  const testIds: string[] = [];
  const macroId = randomUUID();
  const subId = randomUUID();
  const taxonId = randomUUID();
  const metricId = randomUUID();
  const enTag = 'Analyze time-series patterns and forecast sequences';
  const ruTag = 'Выявлять закономерности во временных рядах и прогнозировать следующие значения';

  beforeAll(async () => {
    app = await createE2eApplication();
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await prisma.catalogEntry.deleteMany({ where: { testId: { in: testIds } } });
    await prisma.catalogTestProjection.deleteMany({ where: { testId: { in: testIds } } });
    await prisma.catalogBenchmarkProjection.deleteMany({ where: { benchmarkId: suiteId } });
    await prisma.outboxMessage.deleteMany({ where: { aggregateId: { in: testIds } } });
    await prisma.inboxMessage.deleteMany({ where: { aggregateId: { in: testIds } } });
    await prisma.dictSubGroup.deleteMany({ where: { id: subId } });
    await prisma.dictMacroGroup.deleteMany({ where: { id: macroId } });
    await prisma.dictAbilityTaxon.deleteMany({ where: { id: taxonId } });
    await prisma.metricDefinition.deleteMany({ where: { id: metricId } });
    await app.close();
  });

  it('accepts both languages at HTTP boundary, keeps UUIDs and finds legacy tags through either filter', async () => {
    const cookie = await createAuthCookie(app, Role.Admin);
    const now = new Date();
    const priority = await prisma.metricPriorityLookup.findFirstOrThrow();
    const direction = await prisma.metricDirectionLookup.findFirstOrThrow();
    await prisma.metricDefinition.create({ data: {
      id: metricId, name: 'taxonomy-input-metric', priorityId: priority.id, directionId: direction.id,
    } });
    await prisma.catalogBenchmarkProjection.create({ data: {
      benchmarkId: suiteId, aggregateVersion: 1, name: 'Taxonomy input', nameEn: 'Taxonomy input', sourceCreatedAt: now, sourceUpdatedAt: now,
    } });
    await prisma.dictMacroGroup.create({ data: { id: macroId, name: 'Базовые текстовые способности', nameEn: 'Text Foundational Capabilities' } });
    await prisma.dictSubGroup.create({ data: { id: subId, macroGroupId: macroId, name: 'Знания и понимание', nameEn: 'Knowledge & Comprehension' } });
    await prisma.dictAbilityTaxon.create({ data: { id: taxonId, name: 'Ревью кода', nameEn: 'Code review' } });
    for (const [index, macroGroup] of ['Базовые текстовые способности', 'Text Foundational Capabilities'].entries()) {
      const response = await request(app.getHttpServer()).post('/api/benchmark-tests')
        .set('Cookie', cookie).set('Origin', E2E_ORIGIN).send({
          suiteId, name: `Bilingual ${index}`, nameEn: `Bilingual ${index}`, description: 'Same taxonomy', metrics: ['taxonomy-input-metric'],
          macroGroup, macroGroupId: macroId.toUpperCase(), subGroups: ['Знания и понимание'],
          subGroupIds: [subId.toUpperCase(), subId], abilityTaxons: ['Code review'], abilityTags: [ruTag, ' custom tag '],
        }).expect(202);
      const testId = response.body.aggregateId as string;
      testIds.push(testId);
      const queued = await prisma.outboxMessage.findUniqueOrThrow({ where: { id: response.body.operationId } });
      const command = parseBenchmarkIntegrationMessageV1(queued.payload);
      if (command.eventType !== BENCHMARK_MESSAGE_TYPES.testCreateRequested) throw new Error('Expected create');
      expect(command.data.specification).toMatchObject({
        macroGroupId: macroId, subGroupIds: [subId], abilityTaxonIds: [taxonId], abilityTags: [enTag, ' custom tag '],
      });
      const specification = { ...command.data.specification, abilityTags: [index ? enTag : 'Анализировать паттерны временных рядов и прогнозировать последовательности', ' custom tag '] };
      await app.get(CatalogBenchmarkProjectionService).apply({
        eventId: randomUUID(), eventType: BENCHMARK_MESSAGE_TYPES.testSnapshot, eventVersion: 1,
        occurredAt: now.toISOString(), correlationId: randomUUID(), causationId: response.body.operationId,
        producer: 'benchmark-service', aggregateType: 'test', aggregateId: testId, aggregateVersion: 1,
        data: { test: {
          id: testId, aggregateVersion: 1, createdAt: now.toISOString(), updatedAt: now.toISOString(),
          deletedAt: null, specificationLockedAt: null, specificationLockReason: null, specification,
        } },
      }, { topic: 'taxonomy-input-test', partition: 0, offset: String(index) });
      await request(app.getHttpServer()).patch(`/api/catalog/entries/${testId}/moderation`)
        .set('Cookie', cookie).set('Origin', E2E_ORIGIN).send({ status: 'published' }).expect(200);
      await request(app.getHttpServer()).get(`/api/benchmark-tests/${testId}`).expect(200)
        .expect(({ body }) => expect(body).toMatchObject({ id: testId, macroGroup: { id: macroId, name: 'Базовые текстовые способности' }, abilityTags: [enTag, ' custom tag '] }));
    }
    for (const abilityTag of [enTag, ruTag, ' custom tag ']) {
      await request(app.getHttpServer()).get('/api/benchmark-tests')
        .query({ abilityTags: abilityTag, suiteIds: suiteId }).expect(200)
        .expect(({ body }) => expect(body.total).toBe(2));
      const external = await app.get(ExternalBenchmarkTestsService).search({ filters: {
        benchmarkId: suiteId, macroGroup: 'Text Foundational Capabilities', subGroups: ['Knowledge & Comprehension'],
        abilityTaxons: ['Ревью кода'], abilityTags: [abilityTag],
      } });
      expect(external.total).toBe(2);
    }
    const updated = await request(app.getHttpServer()).patch(`/api/benchmark-tests/${testIds[0]}`)
      .set('Cookie', cookie).set('Origin', E2E_ORIGIN)
      .send({ macroGroupId: macroId.toUpperCase(), subGroups: ['Знания и понимание'], subGroupIds: [subId.toUpperCase(), subId] }).expect(202);
    const queuedUpdate = await prisma.outboxMessage.findUniqueOrThrow({ where: { id: updated.body.operationId } });
    const update = parseBenchmarkIntegrationMessageV1(queuedUpdate.payload);
    if (update.eventType !== BENCHMARK_MESSAGE_TYPES.testUpdateRequested) throw new Error('Expected update');
    expect(update.data.specification).toMatchObject({ macroGroupId: macroId, subGroupIds: [subId] });
    const before = await prisma.outboxMessage.count({ where: { aggregateId: { in: testIds } } });
    await request(app.getHttpServer()).patch(`/api/benchmark-tests/${testIds[0]}`)
      .set('Cookie', cookie).set('Origin', E2E_ORIGIN)
      .send({ macroGroup: 'Базовые текстовые способности', macroGroupId: randomUUID() }).expect(400);
    expect(await prisma.outboxMessage.count({ where: { aggregateId: { in: testIds } } })).toBe(before);
  });
});
