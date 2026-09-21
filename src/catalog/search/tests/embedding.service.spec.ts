import { ConfigService } from '@nestjs/config';
import { EmbeddingEnvType } from '@/configs/types';
import { EmbeddingService } from '../embedding.service';

describe('EmbeddingService', () => {
  const config: EmbeddingEnvType = {
    provider: 'mock',
    url: '',
    model: 'mock-hashed-bow-v1',
    specId: 'mock-hashed-bow-v1:test:dim-1536:l2',
    dimensions: 1_536,
    sourceDimensions: 4_096,
    timeoutMs: 1_000,
    maxRetries: 2,
    retryDelayMs: 0,
    retrievalCandidateLimit: 20,
    batchSize: 32,
  };

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('creates deterministic normalized vectors for local development', async () => {
    const service = createService(config);
    const first = await service.embedQuery('русский диалоговый бенчмарк');
    const second = await service.embedQuery('русский диалоговый бенчмарк');

    expect(first).toEqual(second);
    expect(first.values).toHaveLength(1_536);
    expect(norm(first.values)).toBeCloseTo(1, 10);
  });

});

const createService = (config: EmbeddingEnvType): EmbeddingService =>
  new EmbeddingService({
    getOrThrow: jest.fn().mockReturnValue(config),
  } as unknown as ConfigService);

const norm = (values: readonly number[]): number =>
  Math.sqrt(values.reduce((sum, value) => sum + value * value, 0));
