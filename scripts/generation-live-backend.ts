/** Local-only integration harness: real Nest generation API and PostgreSQL SQL.
 * No production database, credentials or model mocks are used. The Factory may
 * connect to the returned local URL and execute real model/Inventor requests.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { ValidationPipe } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { JwtAuthGuard } from '@/auth/jwt/jwt-auth.guard';
import { JwtStrategy } from '@/auth/jwt/jwt.strategy';
import { OriginCsrfGuard } from '@/common/guards/origin-csrf.guard';
import { GenerationModule } from '@/generation/generation.module';
import { Prisma } from '@/generated/prisma/client';
import { PrismaModule } from '@/prisma/prisma.module';
import { PrismaService } from '@/prisma/prisma.service';

async function main() {
  const directory = resolve('.tmp/generation-live');
  mkdirSync(directory, { recursive: true });
  const db = new PGlite(resolve(directory, 'postgres'));
  if (!(await db.query<{ exists: unknown }>("SELECT to_regclass('conversations') AS exists")).rows[0].exists) {
    await db.exec(`
      CREATE TYPE "ConversationStatus" AS ENUM ('active', 'completed');
      CREATE TABLE conversations (id uuid PRIMARY KEY, user_id text NOT NULL,
        status "ConversationStatus" NOT NULL DEFAULT 'active', intent text NOT NULL DEFAULT 'create_new',
        updated_at timestamptz NOT NULL DEFAULT now());
    `);
    const initial = readFileSync(resolve('prisma/migrations/20260903090000_interviewer_integration_pgvector/migration.sql'), 'utf8');
    await db.exec(initial.match(/CREATE TABLE benchmark_creator_jobs \([\s\S]*?\n\);/)![0]);
    for (const name of ['20260915120000_inventor_job_execution', '20260917120000_inventor_progress_version', '20260921150000_restore_conversation_generation']) {
      await db.exec(readFileSync(resolve('prisma/migrations', name, 'migration.sql'), 'utf8'));
    }
  }
  const sessions = [
    '77777777-7777-4777-8777-777777777778',
    '77777777-7777-4777-8777-777777777779',
    '77777777-7777-4777-8777-777777777780',
    '77777777-7777-4777-8777-777777777781',
    '77777777-7777-4777-8777-777777777782',
    '77777777-7777-4777-8777-777777777783',
    '77777777-7777-4777-8777-777777777784',
    '77777777-7777-4777-8777-777777777785',
  ];
  for (const id of sessions) {
    await db.query('INSERT INTO conversations(id,user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [id, 'live-test-owner']);
  }
  const adapter = (connection: { query: PGlite['query'] }): unknown => ({
    $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const sql = Prisma.sql(strings, ...values);
      return (await connection.query(sql.text, sql.values)).rows;
    },
    $executeRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const sql = Prisma.sql(strings, ...values);
      return (await connection.query(sql.text, sql.values)).affectedRows;
    },
    $transaction: (callback: (tx: unknown) => Promise<unknown>) => db.transaction((tx) => callback(adapter(tx))),
    onModuleInit: async () => undefined,
    onApplicationShutdown: async () => { await db.close(); },
  });
  const jwtSecret = 'local-test-signing-secret';
  const module = await Test.createTestingModule({
    imports: [ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true, load: [() => ({
      agent: { apiKey: 'local-test-token' }, jwtAccessSecret: jwtSecret,
      nodeEnv: 'dev', trustedOrigins: [],
    })] }), PassportModule, PrismaModule, GenerationModule],
    providers: [JwtStrategy,
      { provide: APP_GUARD, useClass: OriginCsrfGuard },
      { provide: APP_GUARD, useClass: JwtAuthGuard },
    ],
  }).overrideProvider(PrismaService).useValue(adapter(db)).compile();
  const app = module.createNestApplication<NestExpressApplication>();
  app.setGlobalPrefix('api');
  app.useBodyParser('json', { limit: '7mb' });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  app.enableShutdownHooks();
  await app.listen(0, '127.0.0.1');
  const info = { baseUrl: `${await app.getUrl()}/api`, conversationIds: sessions,
    cookie: `access_token=${new JwtService({ secret: jwtSecret }).sign({ sub: 'live-test-owner', username: 'local test', role: 'user' })}` };
  writeFileSync(resolve(directory, 'connection.json'), JSON.stringify(info, null, 2));
  process.stdout.write(`Generation live backend ready: ${info.baseUrl}\n`);
}

void main().catch((error: Error) => { process.stderr.write(`${error.stack}\n`); process.exitCode = 1; });
