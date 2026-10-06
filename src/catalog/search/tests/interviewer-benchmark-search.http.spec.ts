import { ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { PassportModule } from '@nestjs/passport';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { JwtAuthGuard } from '@/auth/jwt/jwt-auth.guard';
import { JwtStrategy } from '@/auth/jwt/jwt.strategy';
import { OriginCsrfGuard } from '@/common/guards/origin-csrf.guard';
import { InterviewerServiceTokenGuard } from '@/generation/interviewer-service-token.guard';
import { BenchmarkSearchDocumentBuilder } from '../benchmark-search-document.builder';
import { BenchmarkSearchRepository } from '../benchmark-search.repository';
import { BenchmarkSearchService } from '../benchmark-search.service';
import { EmbeddingService } from '../embedding.service';
import { InterviewerBenchmarkSearchController } from '../interviewer-benchmark-search.controller';

describe('Factory legacy full-text search contract', () => {
  let app: NestExpressApplication;
  const searchNaive = jest.fn();
  const findRepresentativeSubsets = jest.fn();
  const row = (benchmarkId: string) => ({
    benchmarkId, document: `Test ${benchmarkId}`, score: 0.5, vectorScore: 0,
    sourceUpdatedAt: new Date('2026-09-21T00:00:00Z'),
  });

  beforeAll(async () => {
    const values: Record<string, unknown> = {
      'agent.apiKey': 'factory-token', jwtAccessSecret: 'cookie-secret',
      nodeEnv: 'dev', trustedOrigins: [],
      embedding: { retrievalCandidateLimit: 20 },
    };
    const config = {
      get: (key: string) => values[key],
      getOrThrow: (key: string) => values[key],
    };
    const module = await Test.createTestingModule({
      imports: [PassportModule],
      controllers: [InterviewerBenchmarkSearchController],
      providers: [
        JwtStrategy, InterviewerServiceTokenGuard, BenchmarkSearchService,
        { provide: ConfigService, useValue: config },
        { provide: BenchmarkSearchRepository, useValue: { searchNaive, findRepresentativeSubsets } },
        { provide: BenchmarkSearchDocumentBuilder, useValue: {} },
        { provide: EmbeddingService, useValue: {} },
        { provide: APP_GUARD, useClass: OriginCsrfGuard },
        { provide: APP_GUARD, useClass: JwtAuthGuard },
      ],
    }).compile();
    app = module.createNestApplication<NestExpressApplication>();
    app.setGlobalPrefix('api');
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    await app.init();
  });

  afterAll(async () => { await app?.close(); });
  beforeEach(() => {
    jest.clearAllMocks();
    searchNaive.mockResolvedValue([row('test-a'), row('test-b')]);
    findRepresentativeSubsets.mockResolvedValue([
      { testId: 'test-a', id: 'subset-a', description: 'Dataset A' },
    ]);
  });

  const path = '/api/internal/v1/interviewer/benchmark-tests/search';

  it('requires the service token and returns the strict Factory candidate shape', async () => {
    await request(app.getHttpServer()).post(path)
      .send({ query: 'language', top_k: 2 }).expect(401);
    await request(app.getHttpServer()).post(path)
      .set('Authorization', 'Bearer wrong')
      .send({ query: 'language', top_k: 2 }).expect(401);

    await request(app.getHttpServer()).post(path)
      .set('Authorization', 'Bearer factory-token')
      .send({ query: ' language ', top_k: 2 }).expect(201, {
        retrieval_version: 'postgres-substring-v1',
        candidates: [
          { benchmark_id: 'test-a', dataset_id: 'subset-a', score: 0.5,
            benchmark_description: 'Test test-a', dataset_description: 'Dataset A' },
          { benchmark_id: 'test-b', dataset_id: 'benchmark-test:test-b', score: 0.5,
            benchmark_description: 'Test test-b', dataset_description: '' },
        ],
      });
    expect(searchNaive).toHaveBeenCalledTimes(1);
    expect(searchNaive).toHaveBeenCalledWith('language', 2);
    expect(findRepresentativeSubsets).toHaveBeenCalledWith(['test-a', 'test-b']);
  });

  it('rejects blank queries and oversized result requests', async () => {
    await request(app.getHttpServer()).post(path)
      .set('Authorization', 'Bearer factory-token')
      .send({ query: '   ', top_k: 2 }).expect(400);
    await request(app.getHttpServer()).post(path)
      .set('Authorization', 'Bearer factory-token')
      .send({ query: 'language', top_k: 101 }).expect(400);
    expect(searchNaive).not.toHaveBeenCalled();
  });
});
