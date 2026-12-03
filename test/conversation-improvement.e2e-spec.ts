import { randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Role } from '@/common/enums/role.enum';
import { ConversationImprovementService } from '@/conversations/conversation-improvement.service';
import { ConversationsService } from '@/conversations/conversations.service';
import { ConversationsRepository } from '@/conversations/repository/conversations.repository';
import { PrismaService } from '@/prisma/prisma.service';
import { createAuthCookie, E2E_ORIGIN } from './support/auth';
import { createE2eApplication } from './support/create-e2e-application';

describe('Persistent individual Test improvement (PostgreSQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let improvements: ConversationImprovementService;
  let service: ConversationsService;
  let repository: ConversationsRepository;
  const suiteId = randomUUID();
  const testId = randomUUID();
  const owner = '00000000-0000-4000-8000-000000000001';
  const demo = '00000000-0000-4000-8000-000000000004';
  let cookie: string;
  const created: string[] = [];

  beforeAll(async () => {
    app = await createE2eApplication();
    prisma = app.get(PrismaService);
    improvements = app.get(ConversationImprovementService);
    service = app.get(ConversationsService);
    repository = new ConversationsRepository(prisma);
    cookie = await createAuthCookie(app, Role.User);
    await createAuthCookie(app, Role.Demo);
    await prisma.catalogBenchmarkProjection.create({ data: {
      benchmarkId: suiteId, aggregateVersion: 1, name: 'Source Suite', nameEn: 'Source Suite',
      sourceCreatedAt: new Date(), sourceUpdatedAt: new Date(),
    } });
    const snapshot = { id: testId, aggregateVersion: 7, specification: {
      suiteId, name: 'Source Test', nameEn: 'Source Test', description: 'Известная цель',
      subGroupIds: [], abilityTaxonIds: [], modalityIds: [], capabilityIds: [], domainIds: [], subdomainIds: [],
      abilityTags: [], skills: [], metricIds: [], examples: [{ input: 'Original task', output: 'Original answer' }],
      datasetSubsamples: [], references: [], links: [], sizeInSamples: 10000, medianSampleSizeWords: 10,
      requestLengthDist: { min: 1, median: 2, max: 3 }, responseLengthDist: { min: 1, median: 2, max: 3 },
      isDifficultyAutoCalculated: false, isGenerated: false,
    }, specificationLockedAt: null, specificationLockReason: null,
    createdAt: '2026-10-01T00:00:00.000Z', updatedAt: '2026-10-01T00:00:00.000Z', deletedAt: null };
    await prisma.catalogTestProjection.create({ data: {
      testId, benchmarkId: suiteId, aggregateVersion: 7, name: 'Source Test', nameEn: 'Source Test',
      snapshot, sourceCreatedAt: new Date(), sourceUpdatedAt: new Date(),
    } });
    await prisma.catalogEntry.create({ data: { testId, status: 'published' } });
  });

  afterAll(async () => {
    for (const id of created) service.closeSession(id);
    await prisma.conversation.deleteMany({ where: { id: { in: created } } });
    await prisma.catalogEntry.deleteMany({ where: { testId } });
    await prisma.catalogTestProjection.deleteMany({ where: { testId } });
    await prisma.catalogBenchmarkProjection.deleteMany({ where: { benchmarkId: suiteId } });
    await app.close();
  });

  it('creates one conversation concurrently, restores source/specification publicly and keeps full source internal', async () => {
    const id = randomUUID(); created.push(id);
    const before = await prisma.catalogTestProjection.findUniqueOrThrow({ where: { testId } });
    const results = await Promise.all([improvements.create(owner, testId, id), improvements.create(owner, testId, id)]);
    expect(results.map((result) => result.id)).toEqual([id, id]);
    expect(await prisma.conversation.count({ where: { id } })).toBe(1);
    const detail = await request(app.getHttpServer()).get(`/api/conversations/${id}`).set('Cookie', cookie).expect(200);
    expect(detail.body).toMatchObject({ title: 'Улучшение Source Test', sourceTest: { testId, revision: 7, name: 'Source Test' },
      specification: { scenario: 'modify', base: 'Source Test', goal: 'Известная цель' } });
    expect(detail.body).not.toHaveProperty('improvementSource');
    expect(detail.body).not.toHaveProperty('agentContext');
    expect(detail.body.specification.name).toBe('Новый бенчмарк');
    expect(await service.getAgentContext(id)).toMatchObject({ executionMode: 'execute', workflow: { mode: 'modify',
      source: { testId, revision: 7, examples: [{ input: 'Original task', output: 'Original answer' }] } } });
    const patch = await request(app.getHttpServer()).patch(`/api/conversations/${id}`)
      .set('Cookie', cookie).set('Origin', E2E_ORIGIN).send({ isPinned: true }).expect(200);
    expect(patch.body).not.toHaveProperty('improvementSource');
    expect(patch.body.sourceTest.testId).toBe(testId);
    expect(await prisma.catalogTestProjection.findUniqueOrThrow({ where: { testId } })).toEqual(before);
  });

  it('persists trusted source independently from context writes and derives DEMO capability from role', async () => {
    const id = randomUUID(); created.push(id);
    await improvements.create(demo, testId, id);
    await service.updateAgentContext(id, { requirements: { language: 'русский' }, workflow: { source: 'forged' } });
    expect(await service.getAgentContext(id)).toMatchObject({ executionMode: 'prepare_only', workflow: { mode: 'modify',
      source: { testId, revision: 7 } } });
    await expect(improvements.create(owner, testId, id)).rejects.toMatchObject({ status: 404 });
    await repository.softDelete(id, demo);
    await expect(improvements.create(demo, testId, id)).rejects.toMatchObject({ status: 404 });
  });

  it('reuses saved source after catalog changes but refuses new improvements of unpublished tests', async () => {
    const id = randomUUID(); created.push(id);
    await improvements.create(owner, testId, id);
    await prisma.catalogEntry.update({ where: { testId }, data: { status: 'validation' } });
    await expect(improvements.create(owner, testId, randomUUID())).rejects.toMatchObject({ status: 404 });
    expect((await improvements.create(owner, testId, id)).id).toBe(id);
    await prisma.catalogEntry.update({ where: { testId }, data: { status: 'published' } });
  });

  it('freezes completed improvements for ordinary accounts while allowing pins and idempotent context acknowledgements', async () => {
    const id = randomUUID(); created.push(id);
    await improvements.create(owner, testId, id);
    const context = { requirements: { language: 'Русский' }, modification: { sourceTestId: testId, sourceRevision: 7 } };
    await service.updateAgentContext(id, context);
    await prisma.conversation.update({ where: { id }, data: { status: 'completed' } });
    expect(await repository.isFrozen(id, owner)).toBe(true);
    await expect(service.sendUserMessage({ conversationId: id, userId: owner, kind: 'text', value: 'Измени задачу', onAgent: jest.fn() }))
      .rejects.toMatchObject({ status: 403 });
    await expect(service.updateAgentContext(id, { ...context, requirements: { language: 'English' } }))
      .rejects.toMatchObject({ status: 409 });
    await expect(service.updateAgentContext(id, { ...context, modification: { sourceTestId: 'other', sourceRevision: 7 } }))
      .rejects.toMatchObject({ status: 409 });
    await service.updateAgentContext(id, { ...context, pending_output: [] });
    await request(app.getHttpServer()).patch(`/api/conversations/${id}`)
      .set('Cookie', cookie).set('Origin', E2E_ORIGIN).send({ isPinned: true }).expect(200);
    expect(await prisma.message.count({ where: { conversationId: id } })).toBe(0);
  });

  it('confirms a recommendation once, closes the same chat and adds no messages', async () => {
    const { id } = await prisma.conversation.create({ data: { userId: owner, status: 'awaiting_choice', intent: 'find_existing' } });
    created.push(id);
    const recommendation = await prisma.recommendation.create({ data: { conversationId: id, testId } });
    const alternative = await prisma.recommendation.create({ data: { conversationId: id, testId: randomUUID() } });
    const onAgent = jest.fn();
    const params = { recommendationId: recommendation.id, userId: owner, action: 'confirm' as const, onAgent };
    const results = await Promise.all([service.chooseRecommendation(params), service.chooseRecommendation(params)]);
    for (const result of results) expect(result).toMatchObject({ conversationId: id, conversationStatus: 'completed', status: 'selected' });
    await expect(service.chooseRecommendation({ ...params, recommendationId: alternative.id })).rejects.toMatchObject({ status: 409 });
    await expect(service.chooseRecommendation({ ...params, action: 'modify' })).rejects.toMatchObject({ status: 409 });
    expect(onAgent).not.toHaveBeenCalled();
    expect(await prisma.message.count({ where: { conversationId: id } })).toBe(0);
    const detail = await request(app.getHttpServer()).get(`/api/conversations/${id}`).set('Cookie', cookie).expect(200);
    expect(detail.body).toMatchObject({ status: 'completed', readOnly: true });
  });

  it('moves into the trusted source flow in the same chat and fences off old requests', async () => {
    const { id } = await prisma.conversation.create({ data: { userId: owner, status: 'active', intent: 'find_existing' } });
    created.push(id);
    const oldId = randomUUID();
    await repository.createUserResponse({ id: oldId, userId: owner, conversationId: id, role: 'user', kind: 'text', content: 'Найди тест' });
    const recommendation = await prisma.recommendation.create({ data: { conversationId: id, testId } });
    const alternative = await prisma.recommendation.create({ data: { conversationId: id, testId: randomUUID() } });
    let received!: (payload: unknown) => void;
    const question = new Promise<unknown>((resolve) => { received = resolve; });
    const params = { recommendationId: recommendation.id, userId: owner, action: 'modify' as const, onAgent: received };
    await expect(service.chooseRecommendation({ ...params, userId: demo })).rejects.toMatchObject({ status: 404 });
    const results = await Promise.all([service.chooseRecommendation(params), service.chooseRecommendation(params)]);
    for (const result of results) expect(result).toMatchObject({ conversationId: id, conversationStatus: 'active', status: 'selected', sourceTest: { testId, revision: 7 } });
    expect(await question).toMatchObject({ conversationId: id, content: { questionKey: 'modification_source',
      label: 'Улучшаем тест «Source Test». Известные свойства уже добавлены в спецификацию. Что нужно изменить? Остальные свойства сохраним.',
      options: [expect.objectContaining({ id: 'modify-difficulty' }), expect.anything(), expect.anything()] } });
    await expect(service.chooseRecommendation({ ...params, action: 'confirm', recommendationId: alternative.id })).rejects.toMatchObject({ status: 409 });
    await expect(service.chooseRecommendation({ ...params, recommendationId: alternative.id })).rejects.toMatchObject({ status: 409 });
    await expect(service.updateAgentContext(id, { revision: 10, request_id: oldId, attempt: 1 })).rejects.toMatchObject({ status: 409 });
    expect(await repository.createMessage({ conversationId: id, role: 'agent', kind: 'text', content: 'Устаревший ответ',
      response: { requestId: oldId, attempt: 1 } })).toBeNull();
    expect(await repository.findResponseState(id, oldId)).toMatchObject({ status: 'responded' });
    const detail = await request(app.getHttpServer()).get(`/api/conversations/${id}`).set('Cookie', cookie).expect(200);
    expect(detail.body).toMatchObject({ status: 'active', responseState: null, sourceTest: { testId }, specification: { scenario: 'modify' } });
    expect(detail.body.messages.map(({ kind }: { kind: string }) => kind)).toEqual(['text', 'question']);
    const workflow = (await service.getAgentContext(id)).workflow;
    expect(workflow).toMatchObject({ mode: 'modify', fromRecommendation: true, source: { testId, revision: 7 } });
    expect(workflow?.source).not.toHaveProperty('recommendation');
  });

  it('allows one of two competing choices in PostgreSQL', async () => {
    const { id } = await prisma.conversation.create({ data: { userId: owner, status: 'active', intent: 'find_existing' } });
    created.push(id);
    const recommendation = await prisma.recommendation.create({ data: { conversationId: id, testId } });
    const alternative = await prisma.recommendation.create({ data: { conversationId: id, testId: randomUUID() } });
    const source = await improvements.loadPublishedSource(testId);
    const outcomes = await Promise.allSettled([
      repository.chooseRecommendation({ id: recommendation.id, conversationId: id, userId: owner, action: 'modify', source }),
      repository.chooseRecommendation({ id: alternative.id, conversationId: id, userId: owner, action: 'confirm' }),
    ]);
    expect(outcomes.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(await prisma.recommendation.count({ where: { conversationId: id, status: 'selected' } })).toBe(1);
    expect(await prisma.message.count({ where: { conversationId: id } })).toBe(0);
  });

  it('accepts the first modification answer only after persisting the new question', async () => {
    const { id } = await prisma.conversation.create({ data: { userId: owner, status: 'active', intent: 'find_existing' } });
    created.push(id);
    const oldId = randomUUID();
    const input = { userId: owner, conversationId: id, role: 'user' as const, kind: 'text' as const, content: 'Измени сложность' };
    await repository.createUserResponse({ ...input, id: oldId, content: 'Найди тест' });
    const recommendation = await prisma.recommendation.create({ data: { conversationId: id, testId } });
    await repository.chooseRecommendation({ id: recommendation.id, conversationId: id, userId: owner,
      action: 'modify', source: await improvements.loadPublishedSource(testId) });

    const response = { ...input, id: randomUUID(), expectedPhase: recommendation.id };
    await expect(repository.createUserResponse(response)).rejects.toMatchObject({ status: 409 });
    // The Factory carries forward its last revision from Redis after dropping the old search context.
    await service.updateAgentContext(id, { revision: 12, request_id: null, attempt: null,
      modification: { sourceTestId: testId, sourceRevision: 7 }, user_history: [] });
    await expect(repository.createUserResponse(response)).rejects.toMatchObject({ status: 409 });
    expect(await repository.findResponseState(id, response.id)).toBeNull();
    await repository.createMessage({ conversationId: id, role: 'agent', kind: 'question', optionId: 'modification_source',
      content: 'Что нужно изменить?' });
    await expect(repository.createUserResponse(response)).resolves.toMatchObject({ created: true, responseState: { status: 'pending' } });
  });
});
