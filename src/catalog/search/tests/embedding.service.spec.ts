import { ConfigService } from '@nestjs/config';
import { EmbeddingEnvType } from '@/configs/types';
import { EmbeddingService } from '../embedding.service';

describe('EmbeddingService', () => {
  const config: EmbeddingEnvType = {
    provider: 'mock',
    url: '',
    apiKey: '',
    model: 'mock-hashed-bow-v1',
    specId: 'mock-hashed-bow-v1:test:dim-1536:l2',
    dimensions: 1_536,
    sourceDimensions: 4_096,
    queryInstruction: 'retrieve benchmarks',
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

  it('adds the retrieval instruction only to a query', async () => {
    const httpConfig = httpConfiguration();
    const fetchMock = jest.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(embeddingResponse([[3, 4]]))
      .mockResolvedValueOnce(embeddingResponse([[4, 3]]));
    const service = createService(httpConfig);

    await service.embedQuery('медицинские вопросы');
    await service.embedDocument('Описание бенчмарка');

    const queryBody = requestBody(fetchMock, 0);
    const documentBody = requestBody(fetchMock, 1);
    expect(queryBody).toEqual({
      model: 'Qwen/Qwen3-Embedding-8B',
      input: [
        'Instruct: retrieve benchmarks\nQuery: медицинские вопросы',
      ],
    });
    expect(documentBody).toEqual({
      model: 'Qwen/Qwen3-Embedding-8B',
      input: ['Описание бенчмарка'],
    });
    expect(queryBody).not.toHaveProperty('dimensions');
  });

  it('restores batch order, truncates 4096 to 1536 and L2-normalizes', async () => {
    const full = Array<number>(4_096).fill(0);
    full[0] = 3;
    full[1] = 4;
    full[2_000] = 1_000;
    const short = Array<number>(1_536).fill(0);
    short[1] = 5;

    jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      embeddingResponse([short, full], [1, 0])
    );
    const service = createService(httpConfiguration({
      dimensions: 1_536,
      sourceDimensions: 4_096,
    }));

    const result = await service.embedDocuments(['first', 'second']);

    expect(result[0]?.values[0]).toBeCloseTo(0.6);
    expect(result[0]?.values[1]).toBeCloseTo(0.8);
    expect(result[0]?.values).toHaveLength(1_536);
    expect(result[1]?.values[1]).toBeCloseTo(1);
    expect(norm(result[0]?.values ?? [])).toBeCloseTo(1, 10);
    expect(norm(result[1]?.values ?? [])).toBeCloseTo(1, 10);
  });

  it.each([
    [[1, 2, 3], 'expected 1536 or 4096'],
    [['not-a-number', 1] as unknown as number[], 'non-finite'],
    [Array<number>(1_536).fill(0), 'zero norm'],
  ])('rejects an invalid provider vector', async (vector, message) => {
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      embeddingResponse([vector])
    );
    const service = createService(httpConfiguration({
      dimensions: 1_536,
      sourceDimensions: 4_096,
    }));

    await expect(service.embedDocument('document')).rejects.toThrow(message);
  });

  it('retries retryable failures up to two times', async () => {
    const fetchMock = jest.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response('', { status: 503 }))
      .mockRejectedValueOnce(new TypeError('network reset'))
      .mockResolvedValueOnce(embeddingResponse([[3, 4]]));
    const service = createService(httpConfiguration({
      dimensions: 2,
      sourceDimensions: 4,
    }));

    await expect(service.embedDocument('document')).resolves.toEqual(
      expect.objectContaining({ values: [0.6, 0.8] })
    );
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('does not retry a non-retryable 4xx response', async () => {
    const fetchMock = jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('', { status: 400 })
    );
    const service = createService(httpConfiguration());

    await expect(service.embedDocument('document')).rejects.toThrow('HTTP 400');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

const createService = (config: EmbeddingEnvType): EmbeddingService =>
  new EmbeddingService({
    getOrThrow: jest.fn().mockReturnValue(config),
  } as unknown as ConfigService);

const httpConfiguration = (
  overrides: Partial<EmbeddingEnvType> = {}
): EmbeddingEnvType => ({
  ...{
    provider: 'openai-compatible' as const,
    url: 'https://models.example/v1/embeddings',
    apiKey: 'secret',
    model: 'Qwen/Qwen3-Embedding-8B',
    specId: 'qwen:test',
    dimensions: 2,
    sourceDimensions: 4,
    queryInstruction: 'retrieve benchmarks',
    timeoutMs: 1_000,
    maxRetries: 2,
    retryDelayMs: 0,
    retrievalCandidateLimit: 20,
    batchSize: 32,
  },
  ...overrides,
});

const embeddingResponse = (
  vectors: readonly (readonly number[])[],
  indexes?: readonly number[]
): Response => new Response(JSON.stringify({
  model: 'Qwen/Qwen3-Embedding-8B',
  data: vectors.map((embedding, position) => ({
    index: indexes?.[position] ?? position,
    embedding,
  })),
}), { status: 200 });

const requestBody = (
  fetchMock: jest.SpyInstance,
  callIndex: number
): Record<string, unknown> => {
  const options = fetchMock.mock.calls[callIndex]?.[1] as RequestInit;
  if ('string' !== typeof options.body) {
    throw new Error('Expected fetch body to be a JSON string');
  }
  return JSON.parse(options.body) as Record<string, unknown>;
};

const norm = (values: readonly number[]): number =>
  Math.sqrt(values.reduce((sum, value) => sum + value * value, 0));
