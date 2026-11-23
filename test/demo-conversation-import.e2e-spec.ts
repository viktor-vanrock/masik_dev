import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { JwtService } from '@nestjs/jwt';
import { NestExpressApplication } from '@nestjs/platform-express';
import { SwaggerModule } from '@nestjs/swagger';
import request from 'supertest';
import { AUTH_COOKIE_NAME } from '@/auth/cookie/authCookie';
import { BENCHMARK_TEST_CREATE_EXAMPLE } from '@/catalog/benchmark-test/dto/create-benchmark-test.example';
import { swaggerConfig } from '@/configs/swagger.config';
import { CONTACT_CONSENT_VERSION } from '@/contact-requests/consent-version';
import { ConversationsService } from '@/conversations/conversations.service';
import { DemoConversationImportService } from '@/conversations/demo-conversation-import.service';
import { ImportDemoConversationDto } from '@/conversations/dto/import-demo-conversation.dto';
import { DEMO_CHAT_IMPORT_EXAMPLE } from '@/conversations/dto/import-demo-conversation.example';
import { AgentMockService } from '@/conversations/mock/agent.mock.service';
import { IConversationsRepository } from '@/conversations/repository/conversations.repository.interface';
import { BenchmarkJobsService } from '@/generation/benchmark-jobs.service';
import { ProductionJobsService } from '@/generation/production-jobs.service';
import { PrismaService } from '@/prisma/prisma.service';
import { E2E_ORIGIN } from './support/auth';
import { createE2eApplication } from './support/create-e2e-application';

describe('Completed DEMO chat import (PostgreSQL + HTTP)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  const actor = randomUUID(), demo = randomUUID(), user = randomUUID(), admin = randomUUID();
  const ids = [actor, demo, user, admin];
  const cookies = new Map<string, string>();
  const payload = (): ImportDemoConversationDto => ({ ...structuredClone(DEMO_CHAT_IMPORT_EXAMPLE), targetUserId: demo });
  const post = (body: object, key: string = randomUUID(), who: string = actor) => request(app.getHttpServer())
    .post('/api/admin/conversations/import').set('Cookie', cookies.get(who)!).set('Origin', E2E_ORIGIN).set('Idempotency-Key', key).send(body);
  const get = (path: string, who = demo) => request(app.getHttpServer()).get(`/api/${path}`).set('Cookie', cookies.get(who)!);

  beforeAll(async () => {
    app = await createE2eApplication();
    prisma = app.get(PrismaService);
    for (const [id, role] of [[actor, 'SUPERUSER'], [demo, 'DEMO'], [user, 'USER'], [admin, 'ADMIN']] as const) {
      await prisma.user.create({ data: { id, role, username: `import-${id}`, email: `${id}@example.test`, password: 'unused' } });
      cookies.set(id, `${AUTH_COOKIE_NAME}=${await app.get(JwtService).signAsync({ sub: id, username: id, role })}`);
    }
  });

  afterAll(async () => {
    await prisma.contactRequest.deleteMany({ where: { requestOwnerId: { in: ids } } });
    await prisma.$executeRaw`DELETE FROM benchmark_producer_jobs WHERE interview_session_id IN (SELECT conversation_id::text FROM demo_conversation_imports WHERE actor_id = CAST(${actor} AS uuid))`;
    await prisma.$executeRaw`DELETE FROM benchmark_creator_jobs WHERE interview_session_id IN (SELECT conversation_id::text FROM demo_conversation_imports WHERE actor_id = CAST(${actor} AS uuid))`;
    await prisma.conversation.deleteMany({ where: { demoImport: { actorId: actor } } });
    await prisma.user.deleteMany({ where: { id: { in: ids } } });
    await app.close();
  });

  it('imports the documented history, choices, specification, results and preserves normal DEMO restrictions', async () => {
    const body = payload();
    const connected = jest.spyOn(app.get(AgentMockService), 'connect');
    const response = await post(body).expect(201);
    const { id, inventorJobId, producerJobId } = response.body;
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.body).toEqual({ id, userId: demo, title: body.title, status: 'completed', messageCount: body.messages.length,
      inventorJobId, producerJobId, path: `/create?session=${id}` });
    const detail = (await get(`conversations/${id}`).expect(200)).body;
    expect(detail.status).toBe('completed');
    expect(detail.intent).toBe('create_new');
    expect(detail.messages.map(({ role, kind, content }: { role: string; kind: string; content: string }) => ({ role, kind, content })))
      .toEqual(body.messages.map(({ role, kind, content }) => ({ role, kind, content })));
    expect(new Set(detail.messages.map((message: { createdAt: string }) => message.createdAt)).size).toBe(body.messages.length);
    expect(detail.messages[2].options).toEqual(body.messages[2].options);
    expect(detail.messages[2].optionId).toBe('language');
    expect(detail.messages[2].interviewState).toEqual({ goal: 'Проверить ответы службы поддержки', scope: 'Почта и доступ' });
    expect(detail.messages[3].optionId).toBe('ru');
    expect(detail.messages.at(-1).options).toEqual({ status: 'done', generationJobId: inventorJobId });
    expect(detail.specification).toEqual({ name: body.specification.name, goal: body.specification.goal, domain: body.specification.domain,
      language: body.specification.language, metric: body.specification.metric, taskFormat: body.specification.taskFormat, scenario: 'create' });
    expect(detail.responseState).toBeNull();
    expect(detail.contactRequestAvailable).toBe(true);
    expect(detail).not.toHaveProperty('agentContext');
    const generation = (await get(`conversations/${id}/generation`).expect(200)).body;
    expect(generation).toMatchObject({ jobId: inventorJobId, status: 'succeeded', examples: body.inventorExamples });
    const production = (await get(`conversations/${id}/production`).expect(200)).body;
    expect(production).toMatchObject({ jobId: producerJobId, status: 'succeeded', examples: body.productionExamples,
      requestedCount: 2, generatedCount: 2, selectedIndices: [0] });
    const sidebar = (await get('conversations/sidebar').expect(200)).body;
    expect(sidebar.data.some((chat: { id: string }) => chat.id === id)).toBe(true);
    await get(`conversations/${id}`, actor).expect(404);
    await get(`conversations/${id}/generation`, user).expect(404);
    await get(`conversations/${id}/production`, admin).expect(404);
    await request(app.getHttpServer()).post('/api/demo/contacts').set('Cookie', cookies.get(demo)!).set('Origin', E2E_ORIGIN)
      .set('Idempotency-Key', randomUUID()).send({ conversationId: id, fullName: 'Посетитель AIJ', email: 'visitor@example.test', consent: true, consentVersion: CONTACT_CONSENT_VERSION }).expect(201);
    await request(app.getHttpServer()).patch(`/api/conversations/${id}`).set('Cookie', cookies.get(demo)!).set('Origin', E2E_ORIGIN)
      .send({ title: 'Changed' }).expect(409);
    await request(app.getHttpServer()).post(`/api/conversations/${id}/generation/retry`).set('Cookie', cookies.get(demo)!).set('Origin', E2E_ORIGIN).expect(403);
    await request(app.getHttpServer()).post(`/api/conversations/${id}/production`).set('Cookie', cookies.get(demo)!).set('Origin', E2E_ORIGIN)
      .send({ numTasks: 2, creatorJobId: inventorJobId }).expect(403);
    await app.get(ConversationsService).startChat({ conversationId: id, userId: demo, onAgent: () => {} });
    expect(connected).not.toHaveBeenCalled();
    connected.mockRestore();
    expect(await app.get(BenchmarkJobsService).claim()).toEqual({ job: null });
    expect(await app.get(ProductionJobsService).claim()).toEqual({ job: null });
    expect(await prisma.catalogEntry.findUnique({ where: { sourceConversationId: id } })).toBeNull();
  });

  it('replays concurrent retries once, rejects changed payloads, and allows a distinct import key', async () => {
    const body = payload(), key = randomUUID();
    const [first, second] = await Promise.all([post(body, key).expect(201), post(body, key.toUpperCase()).expect(201)]);
    expect(second.body).toEqual(first.body);
    expect(await prisma.demoConversationImport.count({ where: { actorId: actor, idempotencyKey: key } })).toBe(1);
    await post({ ...body, title: 'Another title' }, key).expect(409);
    const third = await post(body).expect(201);
    expect(third.body.id).not.toBe(first.body.id);
    await prisma.conversation.update({ where: { id: first.body.id }, data: { isDeleted: true, deletedAt: new Date() } });
    await post(body, key).expect(409);
  });

  it('does not expose or recreate a transferred import on retry', async () => {
    const key = randomUUID();
    const first = await post(payload(), key).expect(201);
    await prisma.conversation.update({ where: { id: first.body.id }, data: { userId: user } });
    await post(payload(), key).expect(409);
    const connected = jest.spyOn(app.get(AgentMockService), 'connect');
    await app.get(ConversationsService).startChat({ conversationId: first.body.id, userId: user, onAgent: () => {} });
    expect(connected).not.toHaveBeenCalled();
    await expect(app.get(ConversationsService).sendUserMessage({
      conversationId: first.body.id, userId: user, kind: 'text', value: 'Continue', onAgent: () => {},
    })).rejects.toMatchObject({ status: 403 });
    connected.mockRestore();
  });

  it('requires current SUPERUSER role, normal session auth and trusted Origin', async () => {
    for (const who of [demo, user, admin]) await post(payload(), randomUUID(), who).expect(403);
    await request(app.getHttpServer()).post('/api/admin/conversations/import').set('Origin', E2E_ORIGIN).send(payload()).expect(401);
    await request(app.getHttpServer()).post('/api/admin/conversations/import').set('Cookie', cookies.get(actor)!)
      .set('Origin', 'https://untrusted.example').set('Idempotency-Key', randomUUID()).send(payload()).expect(403);
    await prisma.user.update({ where: { id: actor }, data: { role: 'USER' } });
    try {
      await post(payload()).expect(403);
      await expect(app.get(DemoConversationImportService).import(payload(), actor, randomUUID())).rejects.toMatchObject({ status: 403 });
    } finally { await prisma.user.update({ where: { id: actor }, data: { role: 'SUPERUSER' } }); }
  });

  it('requires a real DEMO target and a UUID v4 retry key', async () => {
    await post({ ...payload(), targetUserId: user }).expect(400);
    await post({ ...payload(), targetUserId: randomUUID() }).expect(404);
    await post(payload(), 'not-a-uuid').expect(400);
    await request(app.getHttpServer()).post('/api/admin/conversations/import').set('Cookie', cookies.get(actor)!)
      .set('Origin', E2E_ORIGIN).send(payload()).expect(400);
  });

  it.each([
    ['missing specification', (body: Record<string, unknown>) => { delete body.specification; }],
    ['null specification', (body: Record<string, unknown>) => { body.specification = null; }],
    ['array specification', (body: Record<string, unknown>) => { body.specification = [body.specification]; }],
    ['array question state', (body: Record<string, unknown>) => { (body.messages as Array<{ interviewState: unknown }>)[2].interviewState = []; }],
    ['null requested count', (body: Record<string, unknown>) => { body.productionRequestedCount = null; }],
    ['null pin', (body: Record<string, unknown>) => { body.isPinned = null; }],
    ['empty title', (body: Record<string, unknown>) => { body.title = '   '; }],
    ['unknown field', (body: Record<string, unknown>) => { body.status = 'active'; }],
    ['nested unknown field', (body: Record<string, unknown>) => { (body.specification as Record<string, unknown>).private = 'anything'; }],
    ['no examples', (body: Record<string, unknown>) => { body.inventorExamples = []; }],
    ['too many inventor examples', (body: Record<string, unknown>) => { body.inventorExamples = Array(101).fill({ input: 'Q', output: 'A' }); }],
    ['too many producer examples', (body: Record<string, unknown>) => { body.productionExamples = Array(1001).fill({ input: 'Q', output: 'A' }); }],
    ['invalid examples', (body: Record<string, unknown>) => { body.productionExamples = [{ input: ' ', output: 'A' }]; }],
    ['nonterminal history', (body: Record<string, unknown>) => { (body.messages as Array<{ kind: string }>).at(-1)!.kind = 'text'; }],
    ['wrong role-kind', (body: Record<string, unknown>) => { (body.messages as Array<{ role: string }>)[0].role = 'user'; (body.messages as Array<{ kind: string }>)[0].kind = 'question'; }],
    ['stale choice', (body: Record<string, unknown>) => { (body.messages as Array<{ optionId: string }>)[3].optionId = 'unknown'; }],
    ['mismatching choice label', (body: Record<string, unknown>) => { (body.messages as Array<{ content: string }>)[3].content = 'Английский'; }],
    ['duplicate choices', (body: Record<string, unknown>) => { const options = (body.messages as Array<{ options: Array<{ id: string }> }>)[2].options; options[1].id = options[0].id; }],
  ])('rejects %s without creating any material', async (_name, mutate) => {
    const body = payload() as unknown as Record<string, unknown>;
    const before = await prisma.demoConversationImport.count();
    mutate(body);
    await post(body).expect(400);
    expect(await prisma.demoConversationImport.count()).toBe(before);
  });

  it('rolls back chat and both result snapshots if the final import record cannot be saved', async () => {
    const before = await prisma.conversation.count({ where: { userId: demo } });
    await prisma.$executeRawUnsafe('CREATE FUNCTION reject_demo_import_for_test() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION \'rollback test\'; END; $$ LANGUAGE plpgsql');
    await prisma.$executeRawUnsafe('CREATE TRIGGER reject_demo_import_for_test BEFORE INSERT ON demo_conversation_imports FOR EACH ROW EXECUTE FUNCTION reject_demo_import_for_test()');
    try {
      await post(payload()).expect(500);
      expect(await prisma.conversation.count({ where: { userId: demo } })).toBe(before);
      const orphan = await prisma.$queryRaw<Array<{ count: bigint }>>`SELECT count(*) FROM benchmark_creator_jobs j WHERE NOT EXISTS(SELECT 1 FROM conversations c WHERE c.id::text = j.interview_session_id)`;
      expect(Number(orphan[0].count)).toBe(0);
    } finally {
      await prisma.$executeRawUnsafe('DROP TRIGGER reject_demo_import_for_test ON demo_conversation_imports');
      await prisma.$executeRawUnsafe('DROP FUNCTION reject_demo_import_for_test()');
    }
  });

  const editor = (id: string, who = actor) => get(`admin/conversations/${id}/editor`, who);
  const save = (id: string, document: Record<string, unknown>, who = actor) => {
    const { userId, updatedAt } = document;
    const material = { ...document };
    for (const field of ['id', 'userId', 'owner', 'updatedAt']) delete material[field];
    return request(app.getHttpServer()).put(`/api/admin/conversations/${id}/editor`)
      .set('Cookie', cookies.get(who)!).set('Origin', E2E_ORIGIN)
      .send({ ...material, expectedOwnerId: userId, expectedUpdatedAt: updatedAt });
  };

  it('offers contacts for an existing constructed chat after transfer to DEMO and freezes its server specification', async () => {
    const body = { ...payload(), targetUserId: actor };
    const imported = (await post(body).expect(201)).body;
    const original = (await editor(imported.id).expect(200)).body;
    original.specification.goal = 'Constructed support evaluation';
    await save(imported.id, original).expect(200);
    expect((await get(`conversations/${imported.id}`, actor).expect(200)).body).not.toHaveProperty('contactRequestAvailable');
    await request(app.getHttpServer()).post(`/api/admin/conversations/${imported.id}/transfer`)
      .set('Cookie', cookies.get(actor)!).set('Origin', E2E_ORIGIN).send({ expectedOwnerId: actor, targetUserId: demo }).expect(201);
    const detail = (await get(`conversations/${imported.id}`).expect(200)).body;
    expect(detail).toMatchObject({ status: 'completed', readOnly: true, contactRequestAvailable: true });
    expect(detail).not.toHaveProperty('demoRequest');
    await get(`conversations/${imported.id}`, actor).expect(404);
    const key = randomUUID();
    const contact = (who = demo) => request(app.getHttpServer()).post('/api/demo/contacts')
      .set('Cookie', cookies.get(who)!).set('Origin', E2E_ORIGIN).set('Idempotency-Key', key)
      .send({ conversationId: imported.id, fullName: 'Посетитель AIJ', email: 'visitor@example.test', company: 'Компания',
        consent: true, consentVersion: CONTACT_CONSENT_VERSION });
    const first = await contact().expect(201);
    expect((await contact().expect(201)).body).toEqual(first.body);
    await contact(actor).expect(404);
    const rows = await prisma.contactRequest.findMany({ where: { chatId: imported.id } });
    expect(rows).toHaveLength(1);
    expect(rows[0].materialSnapshot).toMatchObject({ kind: 'completed_demo', requirements: { goal: original.specification.goal } });
    const edited = (await editor(imported.id).expect(200)).body;
    edited.specification.goal = 'A later edit';
    await save(imported.id, edited).expect(200);
    const frozen = await prisma.contactRequest.findUniqueOrThrow({ where: { id: rows[0].id } });
    expect(frozen.materialSnapshot).toEqual(rows[0].materialSnapshot);
    const registry = (await get('contact-requests', admin).expect(200)).body;
    expect(registry.data.find((row: { publicNumber: string }) => row.publicNumber === first.body.publicNumber))
      .toMatchObject({ requirements: { goal: original.specification.goal }, chatAvailable: false });
    await prisma.conversation.update({ where: { id: imported.id }, data: { isDeleted: true, deletedAt: new Date() } });
    await contact().expect(404);
  });

  it('round-trips generation UI components at their history positions without dispatching work', async () => {
    const body = payload();
    body.messages.splice(body.messages.length - 1, 0,
      { role: 'agent', kind: 'text', content: 'Спецификация готова', presentation: { type: 'generation_confirm' } },
      { role: 'agent', kind: 'text', content: 'Запускаю агентов', presentation: { type: 'generation_progress', status: 'running' } },
      { role: 'agent', kind: 'text', content: 'Первые примеры', presentation: { type: 'inventor_examples' } },
      { role: 'agent', kind: 'text', content: 'Сколько заданий собрать?', presentation: { type: 'production_count' } });
    body.messages.at(-1)!.presentation = { type: 'production_result' };
    const connected = jest.spyOn(app.get(AgentMockService), 'connect');
    try {
      const imported = (await post(body).expect(201)).body;
      const detail = (await get(`conversations/${imported.id}`).expect(200)).body;
      for (const [index, message] of body.messages.entries()) {
        if (message.presentation) expect(detail.messages[index].options.demoPresentation).toEqual(message.presentation);
      }
      expect(detail.messages[2].options).toEqual(body.messages[2].options);
      expect(detail.messages.at(-1).options).toMatchObject({ status: 'done', generationJobId: imported.inventorJobId });
      const doc = (await editor(imported.id).expect(200)).body;
      expect(doc.messages.map((message: { presentation?: unknown }) => message.presentation))
        .toEqual(body.messages.map(message => message.presentation));
      const progress = doc.messages.find((message: { presentation?: { type: string } }) => 'generation_progress' === message.presentation?.type);
      progress.presentation.status = 'completed';
      const examples = doc.messages.find((message: { presentation?: { type: string } }) => 'inventor_examples' === message.presentation?.type);
      const examplesId = examples.id;
      delete examples.presentation;
      const saved = (await save(imported.id, doc).expect(200)).body;
      expect(saved.messages.find((message: { id: string }) => message.id === progress.id).presentation)
        .toEqual({ type: 'generation_progress', status: 'completed' });
      expect(saved.messages.find((message: { id: string }) => message.id === examplesId)).not.toHaveProperty('presentation');
      const updated = (await get(`conversations/${imported.id}`).expect(200)).body;
      expect(updated.messages.find((message: { id: string }) => message.id === examplesId).options).toBeNull();
      expect(updated.messages.at(-1).options).toMatchObject({ demoPresentation: { type: 'production_result' },
        status: 'done', generationJobId: imported.inventorJobId });
      await app.get(ConversationsService).startChat({ conversationId: imported.id, userId: demo, onAgent: () => {} });
      expect(connected).not.toHaveBeenCalled();
      expect(await app.get(BenchmarkJobsService).claim()).toEqual({ job: null });
      expect(await app.get(ProductionJobsService).claim()).toEqual({ job: null });
    } finally { connected.mockRestore(); }
  });

  it.each([
    ['unknown type', { type: 'html' }],
    ['unknown property', { type: 'generation_progress', html: '<script>' }],
    ['unknown status', { type: 'generation_progress', status: 'failed' }],
    ['null presentation', null],
    ['array presentation', [{ type: 'generation_progress' }]],
    ['null status', { type: 'generation_progress', status: null }],
    ['status on result', { type: 'production_result', status: 'completed' }],
  ])('rejects invalid presentation metadata on import and edit: %s', async (_name, presentation) => {
    const body = payload();
    const invalid = structuredClone(body);
    Object.assign(invalid.messages.at(-1)!, { presentation });
    await post(invalid).expect(400);
    const imported = (await post(body).expect(201)).body;
    const doc = (await editor(imported.id).expect(200)).body;
    doc.messages.at(-1).presentation = presentation;
    await save(imported.id, doc).expect(400);
  });

  it.each([1, 2, 3])('rejects presentation on user text, questions and choices (message %i)', async index => {
    const invalid = payload();
    invalid.messages[index].presentation = { type: 'generation_progress' };
    await post(invalid).expect(400);
    const imported = (await post(payload()).expect(201)).body;
    const doc = (await editor(imported.id).expect(200)).body;
    doc.messages[index].presentation = { type: 'generation_progress' };
    await save(imported.id, doc).expect(400);
  });

  it('prepares a pinned chat under SUPERUSER for preview, with 200 requested and 191 actual results', async () => {
    const body = { ...payload(), targetUserId: actor, isPinned: true, productionRequestedCount: 200,
      productionExamples: Array.from({ length: 191 }, (_, index) => ({ input: `Question ${index}`, output: 'A' })) };
    const imported = (await post(body).expect(201)).body;
    const detail = (await get(`conversations/${imported.id}`, actor).expect(200)).body;
    expect(detail.pinnedDate).not.toBeNull();
    expect((await get(`conversations/${imported.id}/production`, actor).expect(200)).body)
      .toMatchObject({ requestedCount: 200, generatedCount: 191 });
    const doc = (await editor(imported.id).expect(200)).body;
    expect(doc.owner).toEqual({ id: actor, username: `import-${actor}`, role: 'SUPERUSER' });
    expect(doc.productionRequestedCount).toBe(200);
    expect(doc.isPinned).toBe(true);
    const stored = await prisma.conversation.findUniqueOrThrow({ where: { id: imported.id } });
    const withoutMarker = { ...(stored.agentContext as Record<string, never>) };
    delete withoutMarker.demo_import;
    await expect(app.get(IConversationsRepository).updateAgentContext(imported.id, withoutMarker)).rejects.toMatchObject({ status: 409 });
    await expect(app.get(BenchmarkJobsService).retryForOwner(imported.id, actor))
      .rejects.toMatchObject({ status: 409 });
    await expect(app.get(ProductionJobsService).startForOwner(imported.id, actor, { numTasks: 2 }))
      .rejects.toMatchObject({ status: 409 });
    expect(doc).not.toHaveProperty('agentContext');
    await post({ ...payload(), productionRequestedCount: 1 }).expect(400);
  });

  it('edits messages, ordering, specification and results atomically; preserves contacts and rejects stale saves/replays', async () => {
    const body = payload(), key = randomUUID();
    const imported = (await post(body, key).expect(201)).body;
    // Historical contacts remain intact even though completed imports no longer accept new ones.
    await prisma.contactRequest.create({ data: { chatId: imported.id, requestOwnerId: demo,
      publicNumber: `HISTORICAL-${randomUUID()}`,
      fullName: 'Demo visitor', email: 'demo@example.test', consent: true, consentVersion: 'test' } });
    const contact = await prisma.contactRequest.findFirstOrThrow({ where: { chatId: imported.id } });
    const doc = (await editor(imported.id).expect(200)).body;
    const messageIds = doc.messages.map((message: { id: string }) => message.id);
    doc.title = 'Prepared MMLU chemistry';
    doc.isPinned = true;
    doc.messages[1].content = 'Edited user request';
    doc.messages.at(-1).content = 'Generation finished';
    doc.messages.splice(2, 0, { role: 'agent', kind: 'text', content: 'Preparing the Brief' });
    doc.specification.goal = 'Revised goal';
    doc.productionRequestedCount = 4;
    doc.productionExamples = [{ input: 'New question', output: 'J', explanation: 'Ten choices' }];
    const saved = (await save(imported.id, doc).expect(200)).body;
    expect(saved.updatedAt).not.toBe(doc.updatedAt);
    expect(saved.title).toBe(doc.title);
    expect(saved.messages.filter((message: { id: string }) => messageIds.includes(message.id))).toHaveLength(messageIds.length);
    expect(saved.messages[2].content).toBe('Preparing the Brief');
    expect(saved.specification.goal).toBe('Revised goal');
    expect(saved.productionExamples).toEqual(doc.productionExamples);
    expect(await prisma.contactRequest.findUnique({ where: { id: contact.id } })).toEqual(contact);
    await save(imported.id, doc).expect(409);
    await post(body, key).expect(409);
    expect((await get(`conversations/${imported.id}/production`).expect(200)).body)
      .toMatchObject({ jobId: imported.producerJobId, requestedCount: 4, generatedCount: 1, examples: doc.productionExamples });
    await request(app.getHttpServer()).post(`/api/admin/conversations/${imported.id}/transfer`)
      .set('Cookie', cookies.get(actor)!).set('Origin', E2E_ORIGIN).send({ expectedOwnerId: demo, targetUserId: user }).expect(201);
    await save(imported.id, saved).expect(409);
    await expect(app.get(ConversationsService).sendUserMessage({ conversationId: imported.id, userId: user,
      kind: 'text', value: 'Continue', onAgent: () => {} })).rejects.toMatchObject({ status: 403 });
    expect(await app.get(BenchmarkJobsService).claim()).toEqual({ job: null });
    expect(await app.get(ProductionJobsService).claim()).toEqual({ job: null });
  });

  it('preserves original task metadata and result-message metadata if only the dialogue text changes', async () => {
    const imported = (await post(payload()).expect(201)).body;
    const rawResult = { status: 'succeeded', metrics: { accuracy: 0.97 }, examples: [{ input: 'Question?', task: {
      options: ['Answer one', 'Answer two'], correct_index: 1, metadata: { source: 'mmlu' },
    } }] };
    await prisma.$executeRaw`UPDATE benchmark_producer_jobs SET result = CAST(${JSON.stringify(rawResult)} AS jsonb) WHERE id = CAST(${imported.producerJobId} AS uuid)`;
    const last = await prisma.message.findFirstOrThrow({ where: { conversationId: imported.id, kind: 'result' }, orderBy: { createdAt: 'desc' } });
    await prisma.message.update({ where: { id: last.id }, data: { options: { status: 'done', resultKey: 'original-key', testId: 'original-test' } } });
    const doc = (await editor(imported.id).expect(200)).body;
    expect(doc.productionExamples).toEqual([{ input: 'Question?\nA. Answer one\nB. Answer two', output: 'B' }]);
    doc.messages[0].content = 'Polished introduction';
    await save(imported.id, doc).expect(200);
    const [snapshot] = await prisma.$queryRaw<Array<{ result: unknown }>>`SELECT result FROM benchmark_producer_jobs WHERE id = CAST(${imported.producerJobId} AS uuid)`;
    expect(snapshot.result).toEqual(rawResult);
    expect((await prisma.message.findUniqueOrThrow({ where: { id: last.id } })).options)
      .toMatchObject({ resultKey: 'original-key', testId: 'original-test', status: 'done' });
  });

  it('preserves recommendation service references instead of accepting edited prose as a Test ID', async () => {
    const imported = (await post(payload()).expect(201)).body;
    const sourceTestId = randomUUID();
    const event = await prisma.message.create({ data: { conversationId: imported.id, role: 'user',
      kind: 'recommendation_rejected', content: sourceTestId, createdAt: new Date(Date.now() - 30000) } });
    const doc = (await editor(imported.id).expect(200)).body;
    const message = doc.messages.find((entry: { id: string }) => entry.id === event.id);
    expect(message.content).toBe(sourceTestId);
    message.content = 'No thanks, generate another one';
    await save(imported.id, doc).expect(400);
    expect((await prisma.message.findUniqueOrThrow({ where: { id: event.id } })).content).toBe(sourceTestId);
    message.content = sourceTestId;
    message.presentation = { type: 'generation_progress' };
    await save(imported.id, doc).expect(400);
    delete message.presentation;
    doc.title = 'Polished while preserving the Test link';
    await save(imported.id, doc).expect(200);
    expect((await prisma.message.findUniqueOrThrow({ where: { id: event.id } })).content).toBe(sourceTestId);
  });

  it('protects administrative editor access, foreign IDs, duplicate IDs, active work and deleted chats', async () => {
    const imported = (await post(payload()).expect(201)).body;
    const doc = (await editor(imported.id).expect(200)).body;
    for (const who of [demo, user, admin]) {
      await editor(imported.id, who).expect(403);
      await save(imported.id, doc, who).expect(403);
    }
    await prisma.user.update({ where: { id: actor }, data: { role: 'USER' } });
    try { await editor(imported.id).expect(403); await save(imported.id, doc).expect(403); }
    finally { await prisma.user.update({ where: { id: actor }, data: { role: 'SUPERUSER' } }); }
    const foreign = structuredClone(doc);
    foreign.messages[0].id = randomUUID();
    await save(imported.id, foreign).expect(400);
    const duplicate = structuredClone(doc);
    duplicate.messages[1].id = duplicate.messages[0].id;
    await save(imported.id, duplicate).expect(400);
    const inventedEvent = structuredClone(doc);
    inventedEvent.messages[1].kind = 'recommendation_selected';
    await save(imported.id, inventedEvent).expect(400);
    await prisma.$executeRaw`UPDATE benchmark_creator_jobs SET status = 'running' WHERE id = CAST(${imported.inventorJobId} AS uuid)`;
    await editor(imported.id).expect(409);
    await save(imported.id, doc).expect(409);
    await prisma.$executeRaw`UPDATE benchmark_creator_jobs SET status = 'succeeded' WHERE id = CAST(${imported.inventorJobId} AS uuid)`;
    await prisma.conversation.update({ where: { id: imported.id }, data: { status: 'active' } });
    await editor(imported.id).expect(409);
    await save(imported.id, doc).expect(409);
    await prisma.conversation.update({ where: { id: imported.id }, data: { status: 'completed', isDeleted: true } });
    await editor(imported.id).expect(404);
    await save(imported.id, doc).expect(404);
  });

  it('serializes two edits so exactly one wins without losing the other changes silently', async () => {
    const imported = (await post(payload()).expect(201)).body;
    const doc = (await editor(imported.id).expect(200)).body;
    const [first, second] = await Promise.all([save(imported.id, { ...doc, title: 'First' }), save(imported.id, { ...doc, title: 'Second' })]);
    expect([first.status, second.status].sort()).toEqual([200, 409]);
    expect((await editor(imported.id).expect(200)).body.title).toBe(200 === first.status ? 'First' : 'Second');
  });

  it('publishes the complete Swagger schema and a valid example identical to the handoff JSON', () => {
    const document = SwaggerModule.createDocument(app, swaggerConfig);
    const operation = document.paths['/api/admin/conversations/import'].post!;
    const body = operation.requestBody as {
      content: Record<string, { schema: { $ref: string }; examples: { completed: { value: unknown } } }>;
    };
    expect(body.content['application/json'].schema.$ref).toBe('#/components/schemas/ImportDemoConversationDto');
    expect(body.content['application/json'].examples.completed.value).toEqual(JSON.parse(readFileSync('docs/examples/demo-chat-import.json', 'utf8')));
    expect(document.components!.schemas!.DemoChatMessageDto).toHaveProperty('properties.options');
    expect(operation.parameters).toContainEqual(expect.objectContaining({ name: 'Idempotency-Key', required: true }));
    expect(operation.responses['201']).toBeDefined();
    const catalogBody = document.paths['/api/catalog/submissions'].post!.requestBody as typeof body;
    expect(catalogBody.content['application/json'].examples).toHaveProperty('support.value', BENCHMARK_TEST_CREATE_EXAMPLE);
    expect(BENCHMARK_TEST_CREATE_EXAMPLE).toEqual(JSON.parse(readFileSync('docs/examples/benchmark-test.json', 'utf8')));
    expect(document.components!.schemas!.CreateBenchmarkTestDto).toHaveProperty('properties.examples');
    expect(document.components!.schemas!.BenchmarkExampleDto).toHaveProperty('properties.input');
    expect(document.components!.schemas!.BenchmarkExampleDto).toHaveProperty('properties.output');
  });
});
