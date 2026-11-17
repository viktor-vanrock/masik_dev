import { randomUUID } from 'node:crypto';
import { JwtService } from '@nestjs/jwt';
import { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { AUTH_COOKIE_NAME } from '@/auth/cookie/authCookie';
import { Role } from '@/common/enums/role.enum';
import { CONTACT_CONSENT_VERSION } from '@/contact-requests/consent-version';
import { AdminConversationsService } from '@/conversations/admin-conversations.service';
import { ConversationsGateway } from '@/conversations/conversations.gateway';
import { ConversationsService } from '@/conversations/conversations.service';
import { IConversationsRepository } from '@/conversations/repository/conversations.repository.interface';
import { PrismaService } from '@/prisma/prisma.service';
import { IRecommendationsRepository } from '@/recommendations/repository/recommendations.repository.interface';
import { E2E_ORIGIN } from './support/auth';
import { createE2eApplication } from './support/create-e2e-application';
import type { Socket } from 'socket.io';

describe('SUPERUSER conversation transfer (PostgreSQL + HTTP)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  const actor = randomUUID(), owner = randomUUID(), demo = randomUUID(), admin = randomUUID(), other = randomUUID();
  const userIds = [actor, owner, demo, admin, other];
  const chats: string[] = [];
  const namespace = `transfer-${randomUUID()}`;
  const cookies = new Map<string, string>();
  const read = (path: string, userId = actor) => request(app.getHttpServer()).get(`/api/${path}`).set('Cookie', cookies.get(userId)!);
  const transfer = (id: string, targetUserId: string = demo, expectedOwnerId: string = owner, userId: string = actor) =>
    request(app.getHttpServer())
      .post(`/api/admin/conversations/${id}/transfer`).set('Origin', E2E_ORIGIN).set('Cookie', cookies.get(userId)!)
      .send({ expectedOwnerId, targetUserId });
  const create = async (extra: object = {}) => {
    const chat = await prisma.conversation.create({ data: {
      userId: owner, status: 'completed', intent: 'create_new', title: `${namespace} saved`, ...extra,
    } });
    chats.push(chat.id);
    return chat;
  };
  const jobs = async (id: string, creatorStatus = 'succeeded', producerStatus = 'succeeded') => {
    const creator = randomUUID(), producer = randomUUID();
    const result = JSON.stringify({ examples: [{ question: 'Saved question', answer: 'Saved answer' }] });
    await prisma.$executeRaw`INSERT INTO benchmark_creator_jobs(id, interview_session_id, schema_version, brief, request_hash, status, result, num_tasks)
      VALUES(CAST(${creator} AS uuid),${id},'1.0','{}'::jsonb,${'a'.repeat(64)},${creatorStatus},CAST(${result} AS jsonb),1)`;
    await prisma.$executeRaw`INSERT INTO benchmark_producer_jobs(id, interview_session_id, creator_job_id, brief, seed_examples, requested_count, status, result)
      VALUES(CAST(${producer} AS uuid),${id},CAST(${creator} AS uuid),'{}'::jsonb,'[]'::jsonb,1,${producerStatus},CAST(${result} AS jsonb))`;
    return { creator, producer };
  };
  const material = async (id: string) => ({
    messages: await prisma.message.findMany({ where: { conversationId: id }, orderBy: { id: 'asc' } }),
    creator: await prisma.$queryRaw`SELECT * FROM benchmark_creator_jobs WHERE interview_session_id=${id}`,
    producer: await prisma.$queryRaw`SELECT * FROM benchmark_producer_jobs WHERE interview_session_id=${id}`,
    entry: await prisma.catalogEntry.findUnique({ where: { sourceConversationId: id } }),
    contacts: await prisma.contactRequest.findMany({ where: { chatId: id } }),
  });

  beforeAll(async () => {
    app = await createE2eApplication(); prisma = app.get(PrismaService);
    for (const [id, role] of [[actor, Role.SuperUser], [owner, Role.User], [demo, Role.Demo], [admin, Role.Admin], [other, Role.User]]) {
      await prisma.user.create({ data: { id, role: role as Role, username: `${namespace}-${id.slice(0, 8)}`,
        email: `${id}@example.test`, password: 'unused-test' } });
      cookies.set(id, `${AUTH_COOKIE_NAME}=${await app.get(JwtService).signAsync({ sub: id, username: id, role })}`);
    }
  });

  afterAll(async () => {
    await prisma.contactRequest.deleteMany({ where: { chatId: { in: chats } } });
    await prisma.catalogEntry.deleteMany({ where: { sourceConversationId: { in: chats } } });
    await prisma.$executeRaw`DELETE FROM benchmark_producer_jobs WHERE interview_session_id = ANY(${chats}::text[])`;
    await prisma.$executeRaw`DELETE FROM benchmark_creator_jobs WHERE interview_session_id = ANY(${chats}::text[])`;
    await prisma.conversation.deleteMany({ where: { id: { in: chats } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await app.close();
  });

  it('allows only current SUPERUSER accounts on both endpoints, including stale privileged cookies and direct calls', async () => {
    const chat = await create();
    for (const user of [owner, demo, admin]) {
      await read('admin/conversations', user).expect(403);
      await transfer(chat.id, demo, owner, user).expect(403);
    }
    await request(app.getHttpServer()).get('/api/admin/conversations').expect(401);
    await request(app.getHttpServer()).post(`/api/admin/conversations/${chat.id}/transfer`)
      .set('Origin', E2E_ORIGIN).send({ expectedOwnerId: owner, targetUserId: demo }).expect(401);
    await prisma.user.update({ where: { id: actor }, data: { role: 'USER' } });
    try {
      await read('admin/conversations').expect(403);
      await transfer(chat.id).expect(403);
      await expect(app.get(AdminConversationsService).list({ page: 1, limit: 20 }, actor)).rejects.toMatchObject({ status: 403 });
      await expect(app.get(AdminConversationsService).transfer(chat.id, { expectedOwnerId: owner, targetUserId: demo }, owner))
        .rejects.toMatchObject({ status: 403 });
    } finally {
      await prisma.user.update({ where: { id: actor }, data: { role: 'SUPERUSER' } });
    }
    expect((await prisma.conversation.findUniqueOrThrow({ where: { id: chat.id } })).userId).toBe(owner);
  });

  it('lists only completed nondeleted summaries with stable pagination, searchable title/id/owner and no chat contents', async () => {
    const title = `${namespace}-list`;
    const first = await create({ title, updatedAt: new Date('2030-01-01T00:00:00Z'), agentContext: { secret: 'private-context' } });
    const second = await create({ title, updatedAt: first.updatedAt });
    await create({ title, status: 'active' });
    await create({ title, isDeleted: true });
    await prisma.message.create({ data: { conversationId: first.id, role: 'user', kind: 'text', content: 'private message' } });
    const page1 = await read(`admin/conversations?search=${title}&limit=1&page=1`).expect(200);
    const page2 = await read(`admin/conversations?search=${title}&limit=1&page=2`).expect(200);
    expect(page1.headers['cache-control']).toBe('no-store');
    expect(page1.body.total).toBe(2); expect(page2.body.total).toBe(2);
    expect([page1.body.data[0].id, page2.body.data[0].id]).toEqual([first.id, second.id].sort().reverse());
    expect(Object.keys(page1.body.data[0]).sort()).toEqual([
      'id', 'title', 'status', 'isArchived', 'pinnedDate', 'createdAt', 'updatedAt', 'owner',
    ].sort());
    expect(Object.keys(page1.body.data[0].owner).sort()).toEqual(['id', 'username', 'role'].sort());
    expect(JSON.stringify(page1.body)).not.toMatch(/private|password|email|agentContext|messages/);
    expect((await read(`admin/conversations?search=${first.id}`).expect(200)).body.data.map((row: { id: string }) => row.id)).toEqual([first.id]);
    const ownerName = (await prisma.user.findUniqueOrThrow({ where: { id: owner } })).username;
    const ownerPage = await read(`admin/conversations?search=${ownerName}`).expect(200);
    expect(ownerPage.body.data.every((row: { owner: { id: string } }) => row.owner.id === owner)).toBe(true);
    expect((await read('admin/conversations?search=%27%20OR%20true%20--').expect(200)).body.total).toBe(0);
    for (const query of ['page=0', 'page=1.5', 'limit=101', 'limit=-1', 'limit=1.5', 'page[]=1', `search=${'a'.repeat(256)}`]) {
      await read(`admin/conversations?${query}`).expect(400);
    }
  });

  it('treats LIKE wildcard and escape characters as literal search text', async () => {
    for (const [literal, wildcardMatch] of [['percent%', 'percent-extra'], ['under_score', 'underXscore'], ['back\\slash', 'backslash']]) {
      const title = `${namespace}-${literal}`;
      const chat = await create({ title });
      await create({ title: `${namespace}-${wildcardMatch}` });
      const found = await read(`admin/conversations?search=${encodeURIComponent(title)}`).expect(200);
      expect(found.body.total).toBe(1);
      expect(found.body.data.map((row: { id: string }) => row.id)).toEqual([chat.id]);
    }
  });

  it('moves only ownership, preserves material and historical contacts without offering new contacts for a completed result', async () => {
    const chat = await create({ isArchived: true, pinnedDate: new Date('2026-11-01T10:00:00Z'), agentContext: { requirements: { scope: 'Saved' } } });
    await jobs(chat.id);
    await prisma.message.create({ data: { conversationId: chat.id, role: 'agent', kind: 'result', content: 'Saved answer', interviewState: { scope: 'Saved' } } });
    await prisma.catalogEntry.create({ data: { sourceConversationId: chat.id, testId: randomUUID(), authorId: owner } });
    await prisma.contactRequest.create({ data: { chatId: chat.id, requestOwnerId: owner, idempotencyKey: randomUUID(),
      publicNumber: `TEST-${randomUUID()}`, fullName: 'Existing visitor', email: 'old@example.test', consent: true, consentVersion: 'test' } });
    const before = await material(chat.id);
    const close = jest.spyOn(app.get(ConversationsService), 'closeSession');
    const revoke = jest.spyOn(app.get(ConversationsGateway), 'revokeConversationSubscribers');
    const moved = await transfer(chat.id.toUpperCase(), demo.toUpperCase(), owner.toUpperCase()).expect(201);
    expect(moved.body).toEqual({ id: chat.id, previousOwnerId: owner, userId: demo, title: chat.title });
    expect(close).toHaveBeenCalledWith(chat.id); expect(revoke).toHaveBeenCalledWith(chat.id);
    close.mockRestore(); revoke.mockRestore();
    const saved = await prisma.conversation.findUniqueOrThrow({ where: { id: chat.id } });
    expect({ ...saved, userId: chat.userId, updatedAt: chat.updatedAt }).toEqual(chat);
    expect(await material(chat.id)).toEqual(before);
    for (const suffix of ['', '/generation', '/production']) {
      await read(`conversations/${chat.id}${suffix}`, owner).expect(404);
      await read(`conversations/${chat.id}${suffix}`, demo).expect(200);
    }
    const detail = await read(`conversations/${chat.id}`, demo).expect(200);
    expect(detail.body.messages.map((message: { content: string }) => message.content)).toEqual(['Saved answer']);
    expect(detail.body).not.toHaveProperty('agentContext'); expect(detail.body).not.toHaveProperty('demoRequest');
    expect(detail.body.resultTestId).toBe(before.entry!.testId);
    expect(JSON.stringify(detail.body)).not.toContain('old@example.test');
    expect((await read(`conversations/${chat.id}/generation`, demo)).body.examples).toEqual([{ question: 'Saved question', answer: 'Saved answer' }]);
    expect((await read(`conversations/${chat.id}/production`, demo)).body.examples).toEqual([{ question: 'Saved question', answer: 'Saved answer' }]);
    await request(app.getHttpServer()).post('/api/demo/contacts').set('Origin', E2E_ORIGIN).set('Cookie', cookies.get(demo)!)
      .set('Idempotency-Key', randomUUID()).send({ conversationId: chat.id, fullName: 'New visitor', email: 'new@example.test', consent: true, consentVersion: CONTACT_CONSENT_VERSION }).expect(409);
    const contacts = await prisma.contactRequest.findMany({ where: { chatId: chat.id } });
    expect(contacts).toHaveLength(1);
    expect(contacts.find(contact => 'old@example.test' === contact.email)!.requestOwnerId).toBe(owner);
    await request(app.getHttpServer()).patch(`/api/conversations/${chat.id}`).set('Origin', E2E_ORIGIN).set('Cookie', cookies.get(demo)!)
      .send({ title: 'Changed' }).expect(409);
    await request(app.getHttpServer()).post(`/api/conversations/${chat.id}/generation/retry`).set('Origin', E2E_ORIGIN)
      .set('Cookie', cookies.get(demo)!).expect(403);
    await request(app.getHttpServer()).post(`/api/conversations/${chat.id}/production`).set('Origin', E2E_ORIGIN)
      .set('Cookie', cookies.get(demo)!).send({ numTasks: 1 }).expect(403);
    await transfer(chat.id).expect(409);
  });

  it('rejects unsafe state, missing targets, stale owners, invalid UUIDs and same-owner requests without writes', async () => {
    const completed = await create();
    for (const [extra, expected] of [[{ status: 'active' }, 409], [{ status: 'generating' }, 409], [{ isDeleted: true }, 404]] as const) {
      const chat = await create(extra); await transfer(chat.id).expect(expected);
      expect((await prisma.conversation.findUniqueOrThrow({ where: { id: chat.id } })).userId).toBe(owner);
    }
    await transfer(completed.id, randomUUID()).expect(404);
    await transfer(completed.id, demo, other).expect(409);
    await transfer(completed.id, owner).expect(409);
    await transfer(randomUUID()).expect(404);
    await transfer('invalid').expect(400);
    await transfer(completed.id, 'invalid').expect(400);
    await transfer(completed.id, demo, 'invalid').expect(400);
    expect((await prisma.conversation.findUniqueOrThrow({ where: { id: completed.id } })).userId).toBe(owner);
  });

  it.each(['creator-accepted', 'creator-running', 'producer-accepted', 'producer-running', 'response', 'recommendation', 'hypothesis'])(
    'rejects pending work: %s', async (kind) => {
      const chat = await create();
      if (kind.startsWith('creator-')) await jobs(chat.id, kind.slice(8), 'succeeded');
      else if (kind.startsWith('producer-')) await jobs(chat.id, 'succeeded', kind.slice(9));
      else if ('response' === kind) await prisma.message.create({ data: { conversationId: chat.id, role: 'user', kind: 'text', content: 'Pending',
        options: { responseState: { status: 'pending', attempt: 1, updatedAt: new Date().toISOString() } } } });
      else if ('recommendation' === kind) await prisma.recommendationRequest.create({ data: { conversationId: chat.id, query: 'Pending' } });
      else await prisma.hypothesisGeneration.create({ data: { conversationId: chat.id, testId: randomUUID(), attemptNumber: 1 } });
      await transfer(chat.id).expect(409);
      expect((await prisma.conversation.findUniqueOrThrow({ where: { id: chat.id } })).userId).toBe(owner);
    }
  );

  it('serializes competing transfers so exactly one wins and replay does not reassign', async () => {
    const chat = await create();
    const results = await Promise.all([transfer(chat.id, demo), transfer(chat.id, other)]);
    expect(results.map(result => result.status).sort()).toEqual([201, 409]);
    const winner = results.find(result => 201 === result.status)!.body.userId as string;
    expect((await prisma.conversation.findUniqueOrThrow({ where: { id: chat.id } })).userId).toBe(winner);
    await transfer(chat.id, winner).expect(409);
    await read(`conversations/${chat.id}`, owner).expect(404);
  });

  it('preserves standard role semantics for ordinary targets and permits terminal failed jobs', async () => {
    const chat = await create({ userId: demo });
    await jobs(chat.id, 'failed', 'failed');
    await transfer(chat.id, other, demo).expect(201);
    await request(app.getHttpServer()).patch(`/api/conversations/${chat.id}`).set('Origin', E2E_ORIGIN)
      .set('Cookie', cookies.get(other)!).send({ title: 'Owned by new USER' }).expect(200);
    await read(`conversations/${chat.id}`, demo).expect(404);
    await request(app.getHttpServer()).post('/api/demo/contacts').set('Origin', E2E_ORIGIN).set('Cookie', cookies.get(other)!)
      .set('Idempotency-Key', randomUUID()).send({ conversationId: chat.id, fullName: 'Visitor', email: 'v@example.test', consent: true, consentVersion: CONTACT_CONSENT_VERSION }).expect(403);
  });

  it('rejects an old startChat paused across transfer and filters an old socket rebound after revocation', async () => {
    const chat = await create();
    const repository = app.get(IConversationsRepository);
    const original = repository.findByIdWithMessages.bind(repository);
    let reached!: () => void, release!: () => void;
    const paused = new Promise<void>(resolve => { reached = resolve; });
    const resumed = new Promise<void>(resolve => { release = resolve; });
    const detail = jest.spyOn(repository, 'findByIdWithMessages').mockImplementationOnce(async (...args) => {
      reached(); await resumed; return original(...args);
    });
    const starting = app.get(ConversationsService).startChat({ userId: owner, conversationId: chat.id, onAgent: jest.fn() });
    await paused;
    try {
      await transfer(chat.id, other).expect(201);
    } finally { release(); }
    await expect(starting).rejects.toMatchObject({ status: 404 }); detail.mockRestore();
    const oldEmit = jest.fn(), newEmit = jest.fn();
    const oldSocket = { id: 'old', connected: true, data: { user: { id: owner } }, emit: oldEmit } as unknown as Socket;
    const newSocket = { id: 'new', connected: true, data: { user: { id: other } }, emit: newEmit } as unknown as Socket;
    const gateway = app.get<{
      bindSocket(socket: Socket, id: string): void;
      emitToSubscribers(socket: Socket, id: string, event: string, payload: unknown): Promise<void>;
    }>(ConversationsGateway);
    gateway.bindSocket(oldSocket, chat.id);
    gateway.bindSocket(newSocket, chat.id);
    await gateway.emitToSubscribers(newSocket, chat.id, 'agent_message', { private: 'new owner material' });
    expect(newEmit).toHaveBeenCalledTimes(1); expect(oldEmit).not.toHaveBeenCalled();
    app.get(ConversationsGateway).revokeConversationSubscribers(chat.id);
  });

  it.each(['onSelectRecommendation', 'onRejectRecommendation'] as const)(
    'rechecks ownership under the write lock when %s races with transfer', async (handler) => {
      const chat = await create();
      const recommendation = await prisma.recommendation.create({ data: { conversationId: chat.id, testId: randomUUID() } });
      const repository = app.get(IRecommendationsRepository);
      const original = repository.updatePendingStatus.bind(repository);
      let reached!: () => void, release!: () => void;
      const paused = new Promise<void>(resolve => { reached = resolve; });
      const resumed = new Promise<void>(resolve => { release = resolve; });
      const update = jest.spyOn(repository, 'updatePendingStatus').mockImplementationOnce(async (...args) => {
        reached(); await resumed; return original(...args);
      });
      const emit = jest.fn();
      const socket = { id: 'racing-old-owner', connected: true, data: { user: { id: owner } }, emit } as unknown as Socket;
      const selecting = app.get(ConversationsGateway)[handler](socket, { id: owner, username: 'old owner', role: Role.User },
        { recommendationId: recommendation.id });
      await paused;
      try { await transfer(chat.id, other).expect(201); } finally { release(); }
      await selecting; update.mockRestore();
      expect((await prisma.recommendation.findUniqueOrThrow({ where: { id: recommendation.id } })).status).toBe('pending');
      expect(emit).toHaveBeenCalledWith('error', expect.objectContaining({ message: expect.any(String) }));
      expect(await prisma.message.count({ where: { conversationId: chat.id } })).toBe(0);
    }
  );

  it.each(['startChat', 'regenerateHypotheses'] as const)(
    'invalidates %s when an owned nonnull history snapshot returns after transfer', async (operation) => {
      const chat = await create();
      const repository = app.get(IConversationsRepository);
      const original = repository.findByIdWithMessages.bind(repository);
      let reached!: () => void, release!: () => void;
      const paused = new Promise<void>(resolve => { reached = resolve; });
      const resumed = new Promise<void>(resolve => { release = resolve; });
      const detail = jest.spyOn(repository, 'findByIdWithMessages').mockImplementationOnce(async (...args) => {
        const snapshot = await original(...args); reached(); await resumed; return snapshot;
      });
      const service = app.get(ConversationsService);
      const starting = service[operation]({ userId: owner, conversationId: chat.id, onAgent: jest.fn() });
      await paused;
      try { await transfer(chat.id, other).expect(201); } finally { release(); }
      await expect(starting).rejects.toMatchObject({ status: 404 }); detail.mockRestore();
      const internals = service as unknown as { ownershipOperations: Map<string, unknown>; activeSessions: Map<string, unknown> };
      expect(internals.ownershipOperations.has(chat.id)).toBe(false);
      expect(internals.activeSessions.has(chat.id)).toBe(false);
    }
  );
});
