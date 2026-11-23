import { randomUUID } from 'node:crypto';
import { NotFoundException, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { JwtAuthGuard } from '@/auth/jwt/jwt-auth.guard';
import { JwtStrategy } from '@/auth/jwt/jwt.strategy';
import { OriginCsrfGuard } from '@/common/guards/origin-csrf.guard';
import { RolesGuard } from '@/common/guards/roles.guard';
import { PrismaService } from '@/prisma/prisma.service';
import { CONTACT_CONSENT_OUTDATED_MESSAGE, CONTACT_CONSENT_VERSION } from './consent-version';
import { ContactRequestsRateLimitGuard } from './contact-requests-rate-limit.guard';
import { ContactRequestsController } from './contact-requests.controller';
import { ContactRequestsService } from './contact-requests.service';
import { DemoContactsController } from './demo-contacts.controller';

describe('POST /api/contact-requests', () => {
  let app: NestExpressApplication;
  const service = { create: jest.fn(), list: jest.fn() };
  const config: Record<string, unknown> = {
    jwtAccessSecret: 'contact-request-test-secret', nodeEnv: 'dev', trustedOrigins: [],
  };
  const jwt = new JwtService({ secret: String(config.jwtAccessSecret) });
  const users = new Map([
    ['owner-id', 'USER'], ['demo-id', 'DEMO'], ['ADMIN-id', 'ADMIN'],
    ['SUPERUSER-id', 'SUPERUSER'], ['limited-owner', 'USER'], ['company-owner', 'USER'],
  ].map(([id, role]) => [id, { id, username: id, role }]));
  const key = randomUUID();
  const cookie = `access_token=${jwt.sign({ sub: 'owner-id', username: 'owner', role: 'user' })}`;
  const body = {
    chatId: '11111111-1111-4111-8111-111111111111',
    fullName: '  Иван Иванов  ', email: '  яиты@собака.рф  ', consent: true, consentVersion: CONTACT_CONSENT_VERSION,
  };

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      imports: [PassportModule],
      controllers: [ContactRequestsController, DemoContactsController],
      providers: [
        JwtStrategy,
        { provide: PrismaService, useValue: { user: {
          findUnique: async ({ where }: { where: { id: string } }) => users.get(where.id) ?? null,
        } } },
        { provide: ConfigService, useValue: { get: (key: string) => config[key], getOrThrow: (key: string) => config[key] } },
        { provide: ContactRequestsService, useValue: service },
        ContactRequestsRateLimitGuard,
        { provide: APP_GUARD, useClass: OriginCsrfGuard },
        { provide: APP_GUARD, useClass: JwtAuthGuard },
        { provide: APP_GUARD, useClass: RolesGuard },
      ],
    }).compile();
    app = module.createNestApplication<NestExpressApplication>();
    app.setGlobalPrefix('api');
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    await app.init();
  });
  afterAll(async () => { await app?.close(); });
  beforeEach(() => { jest.clearAllMocks(); service.create.mockResolvedValue({ publicNumber: 'AIJ-2026-ABC123' }); });

  it('documents the complete consent payload for both contact endpoints in OpenAPI', () => {
    const document = SwaggerModule.createDocument(app, new DocumentBuilder().build());
    const schemas = document.components!.schemas!;
    for (const [name, idField] of [['CreateContactRequestDto', 'chatId'], ['CreateDemoContactDto', 'conversationId']]) {
      const schema = schemas[name];
      if ('$ref' in schema) throw new Error('Expected an inline contact schema');
      expect(schema.required).toEqual(expect.arrayContaining([idField, 'fullName', 'email', 'consent', 'consentVersion']));
      expect(schema.properties!.consentVersion).toMatchObject({ type: 'string', enum: [CONTACT_CONSENT_VERSION] });
      expect(schema.properties!.consent).toMatchObject({ type: 'boolean', enum: [true] });
      expect(schema.properties!.company).toMatchObject({ type: 'string', maxLength: 200, nullable: true });
      expect(schema.required).not.toContain('company');
      expect(schema.properties).not.toHaveProperty('chatId' === idField ? 'conversationId' : 'chatId');
    }
    expect(document.paths['/api/demo/contacts'].post!.requestBody).toMatchObject({
      content: { 'application/json': { schema: { $ref: '#/components/schemas/CreateDemoContactDto' } } },
    });
    expect(document.paths['/api/contact-requests'].post!.requestBody).toMatchObject({
      content: { 'application/json': { schema: { $ref: '#/components/schemas/CreateContactRequestDto' } } },
    });
  });

  it('permits administrators and superusers to list contacts and disables response caching', async () => {
    await request(app.getHttpServer()).get('/api/contact-requests').expect(401);
    for (const role of ['USER', 'DEMO']) {
      const token = jwt.sign({ sub: 'DEMO' === role ? 'demo-id' : 'owner-id', username: 'owner', role });
      await request(app.getHttpServer()).get('/api/contact-requests').set('Cookie', `access_token=${token}`).expect(403);
    }
    expect(service.list).not.toHaveBeenCalled();
    service.list.mockResolvedValue({ data: [], nextCursor: null });
    for (const role of ['ADMIN', 'SUPERUSER']) {
      const token = jwt.sign({ sub: `${role}-id`, username: 'admin', role });
      const response = await request(app.getHttpServer()).get('/api/contact-requests')
        .set('Cookie', `access_token=${token}`).expect(200);
      expect(response.headers['cache-control']).toBe('no-store');
      expect(service.list).toHaveBeenCalledWith(`${role}-id`, undefined);
    }
    const token = jwt.sign({ sub: 'SUPERUSER-id', username: 'super', role: 'SUPERUSER' });
    await request(app.getHttpServer()).get('/api/contact-requests?cursor=invalid')
      .set('Cookie', `access_token=${token}`).expect(400);
  });

  it('requires login and a permitted browser origin', async () => {
    await request(app.getHttpServer()).post('/api/contact-requests').set('Idempotency-Key', key)
      .set('Origin', 'http://localhost:5173').send(body).expect(401);
    await request(app.getHttpServer()).post('/api/contact-requests').set('Idempotency-Key', key)
      .set('Cookie', cookie).send(body).expect(403);
    expect(service.create).not.toHaveBeenCalled();
  });

  it('rejects a signed cookie for an account that is absent from the database', async () => {
    const token = jwt.sign({ sub: 'missing-owner', username: 'deleted', role: 'SUPERUSER' });
    await request(app.getHttpServer()).post('/api/contact-requests').set('Idempotency-Key', key)
      .set('Origin', 'http://localhost:5173').set('Cookie', `access_token=${token}`).send(body).expect(401);
    expect(service.create).not.toHaveBeenCalled();
  });

  it('validates, trims, and passes an international email to the owner service', async () => {
    await request(app.getHttpServer()).post('/api/contact-requests').set('Idempotency-Key', key)
      .set('Origin', 'http://localhost:5173').set('Cookie', cookie).send(body)
      .expect(201, { publicNumber: 'AIJ-2026-ABC123' });
    expect(service.create).toHaveBeenCalledWith(expect.objectContaining({
      chatId: body.chatId, fullName: 'Иван Иванов', email: 'яиты@собака.рф', consent: true,
    }), 'owner-id', key);
  });

  it.each([
    { consent: false },
    { fullName: ' A ' },
    { email: 'wrong' },
    { chatId: 'not-a-uuid' },
  ])('rejects an invalid request before saving: %j', async (patch) => {
    await request(app.getHttpServer()).post('/api/contact-requests').set('Idempotency-Key', key)
      .set('Origin', 'http://localhost:5173').set('Cookie', cookie)
      .send({ ...body, ...patch }).expect(400);
    expect(service.create).not.toHaveBeenCalled();
  });

  it.each(['/api/demo/contacts', '/api/contact-requests'])('accepts and validates optional company in %s', async (path) => {
    const companyCookie = `access_token=${jwt.sign({ sub: 'company-owner', username: 'owner', role: 'user' })}`;
    const { chatId, ...contact } = body;
    const data = path.includes('/demo/') ? { ...contact, conversationId: chatId } : body;
    for (const company of [undefined, null, '', '  ', '  Компания  ', 'Я'.repeat(200)]) {
      await request(app.getHttpServer()).post(path).set('Idempotency-Key', key)
        .set('Origin', 'http://localhost:5173').set('Cookie', companyCookie)
        .send({ ...data, company }).expect(201);
      expect(service.create).toHaveBeenLastCalledWith(expect.objectContaining({
        chatId,
      }), 'company-owner', key);
      expect(service.create.mock.calls.at(-1)![0].company).toBe(company === undefined ? undefined : company?.trim() || null);
    }
    service.create.mockClear();
    for (const company of [42, true, [], {}, 'Я'.repeat(201)]) {
      await request(app.getHttpServer()).post(path).set('Idempotency-Key', key)
        .set('Origin', 'http://localhost:5173').set('Cookie', companyCookie)
        .send({ ...data, company }).expect(400);
    }
    expect(service.create).not.toHaveBeenCalled();
  });

  it.each([undefined, 'aij-marketing-consent-2026-02', 'future-version'])(
    'rejects an absent or different consent version before saving: %s', async consentVersion => {
      const { chatId, ...contact } = body;
      for (const path of ['/api/contact-requests', '/api/demo/contacts']) {
        const data = path.includes('/demo/') ? { ...contact, conversationId: chatId, consentVersion } : { ...body, consentVersion };
        const response = await request(app.getHttpServer()).post(path).set('Idempotency-Key', key)
          .set('Origin', 'http://localhost:5173').set('Cookie', cookie).send(data).expect(400);
        expect(response.body.message).toContain(CONTACT_CONSENT_OUTDATED_MESSAGE);
      }
      expect(service.create).not.toHaveBeenCalled();
    }
  );

  it('maps a missing or foreign chat to 404', async () => {
    service.create.mockRejectedValueOnce(new NotFoundException('Chat not found'));
    await request(app.getHttpServer()).post('/api/contact-requests').set('Idempotency-Key', key)
      .set('Origin', 'http://localhost:5173').set('Cookie', cookie)
      .send(body).expect(404);
  });

  it('limits writes per authenticated account', async () => {
    const limitedCookie = `access_token=${jwt.sign({ sub: 'limited-owner', username: 'limited', role: 'user' })}`;
    for (let i = 0; i < 60; i += 1) {
      await request(app.getHttpServer()).post('/api/contact-requests').set('Idempotency-Key', key)
        .set('Origin', 'http://localhost:5173').set('Cookie', limitedCookie)
        .send(body).expect(201);
    }
    const calls = service.create.mock.calls.length;
    const response = await request(app.getHttpServer()).post('/api/contact-requests').set('Idempotency-Key', key)
      .set('Origin', 'http://localhost:5173').set('Cookie', limitedCookie)
      .send(body).expect(429);
    expect(response.headers['retry-after']).toBeDefined();
    expect(service.create).toHaveBeenCalledTimes(calls);
  });

  it('passes the canonical DTO and key to the same service as the legacy alias', async () => {
    const { chatId, ...contact } = body;
    await request(app.getHttpServer()).post('/api/demo/contacts').set('Idempotency-Key', key)
      .set('Origin', 'http://localhost:5173').set('Cookie', cookie)
      .send({ ...contact, conversationId: chatId }).expect(201);
    expect(service.create).toHaveBeenCalledWith(expect.objectContaining({
      chatId, fullName: 'Иван Иванов', email: 'яиты@собака.рф', consent: true,
    }), 'owner-id', key);
  });

  it.each(['/api/demo/contacts', '/api/contact-requests'])('requires a UUID v4 key for %s', async (path) => {
    const { chatId, ...contact } = body;
    const data = path.includes('/demo/') ? { ...contact, conversationId: chatId } : body;
    for (const invalid of [undefined, 'shared-key', '00000000-0000-1000-8000-000000000000']) {
      const pending = request(app.getHttpServer()).post(path)
        .set('Origin', 'http://localhost:5173').set('Cookie', cookie);
      if (invalid !== undefined) pending.set('Idempotency-Key', invalid);
      await pending.send(data).expect(400);
    }
    expect(service.create).not.toHaveBeenCalled();
  });
});
