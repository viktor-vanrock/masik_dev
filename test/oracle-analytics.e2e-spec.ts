import { randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Role } from '@/common/enums/role.enum';
import { PrismaService } from '@/prisma/prisma.service';
import { createAuthCookie, E2E_ORIGIN } from './support/auth';
import { createE2eApplication } from './support/create-e2e-application';

describe('Landing oracle analytics (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  beforeAll(async () => {
    app = await createE2eApplication();
    prisma = app.get(PrismaService);
  });

  beforeEach(async () => {
    await prisma.analyticsEvent.deleteMany({ where: { type: 'oracle_interaction' } });
  });

  afterAll(async () => {
    await prisma.analyticsEvent.deleteMany({ where: { type: 'oracle_interaction' } });
    await app.close();
  });

  const postEvent = (data: Record<string, unknown>) =>
    request(app.getHttpServer())
      .post('/api/analytics/oracle-events')
      .set('Origin', E2E_ORIGIN)
      .send(data);

  it('stores anonymous clicks and serves period counts only to administrators', async () => {
    const category = { action: 'category_select', categoryId: 'ml' };
    const scenario = { categoryId: 'ml', scenarioId: 'scenario-final-ml-1' };
    const sessionId = randomUUID();
    const response = await postEvent({
      ...category,
      sessionId,
      metadata: { text: 'ignore@example.test' },
      userId: 'untrusted-user',
    }).expect(201);
    await postEvent(category).expect(201);
    await postEvent({ ...scenario, action: 'scenario_select' }).expect(201);
    await postEvent({ ...scenario, action: 'catalog_open', destination: 'search' }).expect(201);
    await postEvent({ ...scenario, action: 'catalog_open', destination: 'benchmark' }).expect(201);
    await postEvent({ ...scenario, action: 'next_scenario' }).expect(201);
    await postEvent({ ...scenario, action: 'criteria_open' }).expect(201);
    await postEvent({ ...scenario, action: 'benchmark_create' }).expect(201);
    await prisma.analyticsEvent.create({
      data: {
        type: 'oracle_interaction',
        metadata: category,
        eventDate: new Date('2020-01-01T00:00:00Z'),
        createdAt: new Date('2020-01-01T00:00:00Z'),
      },
    });

    const event = await prisma.analyticsEvent.findUniqueOrThrow({ where: { id: response.body.id } });
    expect(event).toMatchObject({
      type: 'oracle_interaction',
      metadata: category,
      sessionIdHash: expect.stringMatching(/^[0-9a-f]{64}$/),
      userId: null,
      ipHash: null,
      userAgent: null,
    });

    const getOverview = () =>
      request(app.getHttpServer()).get('/api/analytics/oracle-overview');
    await getOverview().expect(401);
    const user = await createAuthCookie(app, Role.User);
    await getOverview().set('Cookie', user).expect(403);
    const admin = await createAuthCookie(app, Role.Admin);
    const now = Date.now();
    const overview = await getOverview().set('Cookie', admin).query({
      from: new Date(now - 60_000).toISOString(),
      to: new Date(now + 60_000).toISOString(),
    }).expect(200);
    expect(overview.body.rows).toEqual([
      { ...category, scenarioId: null, destination: null, count: 2 },
      { action: 'benchmark_create', ...scenario, destination: null, count: 1 },
      { action: 'catalog_open', ...scenario, destination: 'benchmark', count: 1 },
      { action: 'catalog_open', ...scenario, destination: 'search', count: 1 },
      { action: 'criteria_open', ...scenario, destination: null, count: 1 },
      { action: 'next_scenario', ...scenario, destination: null, count: 1 },
      { action: 'scenario_select', ...scenario, destination: null, count: 1 },
    ]);
    const superUser = await createAuthCookie(app, Role.SuperUser);
    await getOverview().set('Cookie', superUser).expect(200);
  });

  it('rejects malformed dimensions without recording any events', async () => {
    for (const invalid of [
      { action: 'unknown' },
      { categoryId: 'sensitive@example.test' },
      { scenarioId: 'sensitive@example.test' },
      { scenarioId: 'scenario-final-biz-1' },
      { scenarioId: null },
      { sessionId: 'sensitive@example.test' },
      { action: 'category_select' },
      { action: 'catalog_open' },
      { action: 'catalog_open', destination: 'https://example.test/private' },
      { destination: 'search' },
    ]) {
      await postEvent({
        action: 'scenario_select',
        categoryId: 'ml',
        scenarioId: 'scenario-final-ml-1',
        ...invalid,
      }).expect(400);
    }
    await expect(prisma.analyticsEvent.count({ where: { type: 'oracle_interaction' } })).resolves.toBe(0);
  });
});
