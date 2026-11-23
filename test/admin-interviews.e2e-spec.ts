import { randomUUID } from 'node:crypto';
import { JwtService } from '@nestjs/jwt';
import { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { AUTH_COOKIE_NAME } from '@/auth/cookie/authCookie';
import { PrismaService } from '@/prisma/prisma.service';
import { createE2eApplication } from './support/create-e2e-application';

describe('Administrative interview and Brief export (PostgreSQL + HTTP)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  const path = '/api/admin/conversations';
  const owner = randomUUID(), superuser = randomUUID(), admin = randomUUID();
  const prepared = randomUUID(), collected = randomUUID(), generated = randomUUID();
  const deleted = randomUUID(), demo = randomUUID(), empty = randomUUID();
  const users = [owner, superuser, admin];
  const interviews = [prepared, collected, generated, demo, ...Array.from({ length: 19 }, () => randomUUID())];
  const cookies = new Map<string, string>();
  const requirements = { goal: 'Проверить точность ответа', task_count: '10' };
  const savedBrief = { schema_version: '1.0', task_context: { real_world_tasks: 'Поддержка' } };
  const olderBrief = { schema_version: '1.0', task_context: { real_world_tasks: 'Другой сценарий' } };
  const title = `AIJ % ${owner}`;
  const get = (suffix: string, actor = superuser) =>
    request(app.getHttpServer()).get(`${path}/${suffix}`).set('Cookie', cookies.get(actor)!);

  beforeAll(async () => {
    app = await createE2eApplication();
    prisma = app.get(PrismaService);
    for (const [id, role] of [[owner, 'DEMO'], [superuser, 'SUPERUSER'], [admin, 'ADMIN']] as const) {
      await prisma.user.create({
        data: { id, role, username: `interviews-${id}`, email: `${id}@example.test`, password: 'unused' },
      });
      const token = await app.get(JwtService).signAsync({ sub: id, username: id, role: 'SUPERUSER' });
      cookies.set(id, `${AUTH_COOKIE_NAME}=${token}`);
    }
    await prisma.conversation.createMany({ data: [
      ...interviews.map(id => ({
        id, userId: owner, title, intent: 'create_new' as const,
        ...(id === prepared ? {
          isArchived: true, agentContext: { requirements, prepared_brief: {
            status: 'ready', requirements, brief: savedBrief,
          }, messages: [{ tool_calls: 'private' }] },
        } : id === collected ? {
          agentContext: { requirements, prepared_brief: { status: 'collected', requirements, brief: savedBrief } },
        } : id === generated ? {
          status: 'generating' as const,
          agentContext: { requirements, prepared_brief: { status: 'ready', requirements: { goal: 'Устарело' }, brief: savedBrief } },
        } : id === demo ? {
          status: 'completed' as const, agentContext: { requirements, demo_import: { kind: 'demo_import' } },
        } : {}),
      })),
      { id: deleted, userId: owner, title, intent: 'create_new', isDeleted: true, agentContext: { requirements } },
      { id: empty, userId: owner, title, intent: 'create_new' },
      { userId: owner, title: title.replace('%', 'другое'), intent: 'create_new', agentContext: { requirements } },
    ] });
    await prisma.message.createMany({ data: [
      ...interviews.map(conversationId => ({ conversationId, role: 'user' as const, kind: 'text' as const,
        content: 'Ответ посетителя', options: { responseState: 'private' }, createdAt: new Date('2026-11-21T10:01:00Z') })),
      { conversationId: prepared, role: 'agent', kind: 'question', content: 'Что проверяем?', interviewState: requirements,
        options: [{ id: 'contract', label: 'Договор' }], createdAt: new Date('2026-11-21T10:00:00Z') },
    ] });
    for (const [id, schema, brief] of [[prepared, '1.0', olderBrief], [generated, '1.0', olderBrief],
      [demo, 'demo-import-v1', { specification: { goal: 'Синтетический' } }]] as const) {
      await prisma.$executeRaw`INSERT INTO benchmark_creator_jobs
        (id, interview_session_id, schema_version, brief, request_hash, status, num_tasks)
        VALUES (${randomUUID()}::uuid, ${id}, ${schema}, ${JSON.stringify(brief)}::jsonb, ${'a'.repeat(64)}, 'succeeded', 10)`;
    }
  });

  afterAll(async () => {
    await prisma.$executeRaw`DELETE FROM benchmark_creator_jobs WHERE interview_session_id = ANY(${[prepared, generated, demo]}::text[])`;
    await prisma.conversation.deleteMany({ where: { userId: owner } });
    await prisma.user.deleteMany({ where: { id: { in: users } } });
    await app.close();
  });

  it('requires the current SUPERUSER role for the list, detail and download', async () => {
    for (const suffix of ['interviews', `${prepared}/interview`, 'interviews/export']) {
      await request(app.getHttpServer()).get(`${path}/${suffix}`).expect(401);
      await get(suffix, owner).expect(403);
      await get(suffix, admin).expect(403);
    }
  });

  it('paginates and searches transcripts without returning their text or Briefs', async () => {
    const response = await get('interviews').query({ search: title, limit: 20 }).expect(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.body.total).toBe(interviews.length);
    expect(response.body.data).toHaveLength(20);
    expect(response.body.data[0]).not.toHaveProperty('messages');
    expect(response.body.data[0]).not.toHaveProperty('brief');
    const second = await get('interviews').query({ search: title, limit: 20, page: 2 }).expect(200);
    const all = [...response.body.data, ...second.body.data];
    expect(new Set(all.map(row => row.id))).toEqual(new Set(interviews));
    expect(all.find(row => row.id === collected)).toMatchObject({ hasBrief: true, briefStatus: 'collected' });
    await get('interviews').query({ limit: 101 }).expect(400);
    await get('interviews/export?search[]=first&search[]=second').expect(400);
  });

  it('exports collected and ready Briefs, preserves the order of messages and excludes private context', async () => {
    const detail = await get(`${prepared}/interview`).expect(200);
    expect(detail.body).toMatchObject({
      id: prepared, status: 'active', hasBrief: true, briefStatus: 'ready', briefSource: 'prepared', brief: savedBrief, requirements,
      owner: { id: owner, role: 'DEMO' },
      messages: [{ content: 'Что проверяем?', interviewState: requirements, options: [{ id: 'contract', label: 'Договор' }] },
        { content: 'Ответ посетителя' }],
    });
    expect(detail.body.owner).not.toHaveProperty('email');
    expect(detail.body).not.toHaveProperty('agentContext');
    expect(detail.body.messages[1]).not.toHaveProperty('options');
    await get(`${deleted}/interview`).expect(404);
    await get(`${empty}/interview`).expect(404);
    await get('invalid/interview').expect(400);

    const file = await get('interviews/export').query({ search: title, page: 2, limit: 1 }).expect(200);
    expect(file.headers['cache-control']).toBe('no-store');
    expect(file.headers['content-disposition']).toBe('attachment; filename="interviews-and-briefs.json"');
    expect(new Set(file.body.map(row => row.id))).toEqual(new Set(interviews));
    expect(file.body).toHaveLength(interviews.length);
    expect(file.body.find(row => row.id === prepared)).toEqual(detail.body);
    expect(file.body.find(row => row.id === collected)).toMatchObject({
      hasBrief: true, briefStatus: 'collected', briefSource: 'prepared', brief: savedBrief,
    });
    expect(file.body.find(row => row.id === generated)).toMatchObject({
      hasBrief: true, briefStatus: 'ready', briefSource: 'creator_job', brief: olderBrief,
    });
    expect(file.body.find(row => row.id === demo)).toMatchObject({
      importedDemo: true, hasBrief: false, briefStatus: null, briefSource: null, brief: null,
    });
    expect((await get('interviews/export').query({ search: randomUUID() }).expect(200)).body).toEqual([]);
  });

  it('fails the download when PostgreSQL fails before or during streaming', async () => {
    const transaction = prisma.$transaction.bind(prisma);
    const failure = jest.spyOn(prisma, '$transaction');
    const error = new Error('internal database details');
    try {
      failure.mockRejectedValueOnce(error);
      const response = await get('interviews/export').query({ search: title }).expect(500);
      expect(response.headers['content-disposition']).toBeUndefined();
      expect(response.body).toEqual({ statusCode: 500, message: 'Не удалось выгрузить интервью' });

      failure.mockImplementationOnce(transaction).mockRejectedValueOnce(error);
      await expect(get('interviews/export').query({ search: title })).rejects.toThrow(/aborted|socket hang up/i);
    } finally {
      failure.mockRestore();
    }
  });
});
