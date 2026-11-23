import { randomUUID } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { AUTH_COOKIE_NAME } from '@/auth/cookie/authCookie';
import { CONTACT_CONSENT_VERSION } from '@/contact-requests/consent-version';
import { IConversationsRepository } from '@/conversations/repository/conversations.repository.interface';
import { Role } from '@/generated/prisma/client';
import { PrismaService } from '@/prisma/prisma.service';
import { E2E_ORIGIN } from './support/auth';
import { createE2eApplication } from './support/create-e2e-application';

describe('contact registry (PostgreSQL + real HTTP)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  const admin = randomUUID();
  const demo = randomUUID();
  let adminCookie: string;
  let demoCookie: string;
  let chatIds: string[];
  const contacts = Array.from({ length: 45 }, (_, index) => ({
    id: randomUUID(), createdAt: new Date(index < 10 ? '2100-01-02T00:00:00Z' : '2100-01-01T00:00:00Z'),
    company: index % 2 ? null : 'Компания',
  }));

  beforeAll(async () => {
    app = await createE2eApplication();
    prisma = app.get(PrismaService);
    for (const [id, role] of [[admin, Role.ADMIN], [demo, Role.DEMO]] as const) {
      await prisma.user.create({ data: { id, role, username: `registry-${id}`, email: `${id}@example.test`, password: 'unused' } });
    }
    const sign = async (sub: string, role: string) => `${AUTH_COOKIE_NAME}=${await app.get(JwtService).signAsync({ sub, username: sub, role })}`;
    adminCookie = await sign(admin, Role.ADMIN);
    demoCookie = await sign(demo, Role.DEMO);
    chatIds = [];
    for (const [userId, isDeleted] of [[admin, false], [demo, false], [admin, true]] as const) {
      chatIds.push((await prisma.conversation.create({ data: { userId, isDeleted, title: `Registry ${chatIds.length}` } })).id);
    }
    await prisma.contactRequest.createMany({ data: contacts.map((item, index) => ({
      ...item, publicNumber: `AIJ-${item.id}`, chatId: chatIds[index % chatIds.length], fullName: 'Тест Посетитель',
      email: 'visitor@example.test', consent: true, consentVersion: 'test',
      materialSnapshot: { preparedBrief: { requirements: { goal: 'Test model', task_count: '5', privateNumber: 42 }, brief: { private: true } } },
    })) });
  });

  afterAll(async () => {
    const chats = await prisma.conversation.findMany({ where: { userId: { in: [admin, demo] } }, select: { id: true } });
    await prisma.contactRequest.deleteMany({ where: { chatId: { in: chats.map(chat => chat.id) } } });
    await prisma.conversation.deleteMany({ where: { userId: { in: [admin, demo] } } });
    await prisma.user.deleteMany({ where: { id: { in: [admin, demo] } } });
    await app.close();
  });

  it('paginates tied timestamps without gaps or duplicates and returns only allowed material', async () => {
    const rows: Array<{ publicNumber: string; chatId: string; company: string | null; chatAvailable: boolean; requirements: unknown }> = [];
    const lengths: number[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 10; page += 1) {
      const response = await request(app.getHttpServer()).get('/api/contact-requests')
        .query(cursor ? { cursor } : {}).set('Cookie', adminCookie).expect(200);
      expect(response.headers['cache-control']).toBe('no-store');
      lengths.push(response.body.data.length);
      rows.push(...response.body.data);
      cursor = response.body.nextCursor;
      if (!cursor) break;
    }
    expect(cursor).toBeNull();
    expect(lengths).toEqual([20, 20, 5]);
    const expected = [...contacts].sort((left, right) =>
      right.createdAt.getTime() - left.createdAt.getTime() || right.id.localeCompare(left.id));
    expect(rows.map(row => row.publicNumber)).toEqual(expected.map(item => `AIJ-${item.id}`));
    expect(rows.map(row => row.company)).toEqual(expected.map(item => item.company));
    expect(new Set(rows.map(row => row.publicNumber)).size).toBe(45);
    for (const row of rows) {
      expect(row.chatAvailable).toBe(row.chatId === chatIds[0]);
      expect(row.requirements).toEqual({ goal: 'Test model', task_count: '5' });
      expect(row).not.toHaveProperty('materialSnapshot');
      expect(row).not.toHaveProperty('preparedBrief');
    }
    await request(app.getHttpServer()).get('/api/contact-requests').query({ cursor: randomUUID() }).set('Cookie', adminCookie).expect(400);
    await request(app.getHttpServer()).get('/api/contact-requests').set('Cookie', demoCookie).expect(403);
    await prisma.user.update({ where: { id: admin }, data: { role: Role.USER } });
    try {
      await request(app.getHttpServer()).get('/api/contact-requests').set('Cookie', adminCookie).expect(403);
    } finally {
      await prisma.user.update({ where: { id: admin }, data: { role: Role.ADMIN } });
    }
  });

  it('saves and freezes a trusted local mock result without offering contacts for completed material', async () => {
    const id = (await prisma.conversation.create({ data: { userId: demo } })).id;
    const repository = app.get(IConversationsRepository);
    const config = app.get(ConfigService);
    const environment = config.get<string>('nodeEnv');
    config.set('nodeEnv', 'dev');
    try {
      await repository.createMessage({ id: randomUUID(), conversationId: id, role: 'agent', kind: 'result',
        content: 'Mock draft', options: { resultKey: 'mock_draft_ready', status: 'done' }, completeDemo: true });
      const saved = await prisma.conversation.findUniqueOrThrow({ where: { id } });
      expect(saved.status).toBe('completed');
      expect(saved.agentContext).toBeNull();
      const detail = await request(app.getHttpServer()).get(`/api/conversations/${id}`).set('Cookie', demoCookie).expect(200);
      expect(detail.body).not.toHaveProperty('demoRequest');
      for (const body of [{ title: 'Changed' }, { isArchived: true }]) {
        await request(app.getHttpServer()).patch(`/api/conversations/${id}`).set('Origin', E2E_ORIGIN)
          .set('Cookie', demoCookie).send(body).expect(409);
      }
      await expect(repository.createUserResponse({ id: randomUUID(), conversationId: id, userId: demo,
        role: 'user', kind: 'text', content: 'Change draft' })).rejects.toMatchObject({ status: 409 });
      await request(app.getHttpServer()).post('/api/demo/contacts').set('Origin', E2E_ORIGIN)
        .set('Cookie', demoCookie).set('Idempotency-Key', randomUUID())
        .send({ conversationId: id, fullName: 'Тест Посетитель', email: 'visitor@example.test', consent: true, consentVersion: CONTACT_CONSENT_VERSION }).expect(409);
    } finally {
      config.set('nodeEnv', environment);
    }
  });
});
