import { ConfigService } from '@nestjs/config';
import { EmbeddingEnvType } from '@/configs/types';
import { EmbeddingService } from '../embedding.service';

const config: EmbeddingEnvType = {
  provider: 'gigachat', model: 'Embeddings-2', dimensions: 1024,
  sourceDimensions: 1024, specId: 'gigachat-test',
  url: 'https://gigachat.example/embeddings', authUrl: 'https://auth.example/oauth',
  credentials: 'test-credentials', scope: 'GIGACHAT_API_CORP',
  timeoutMs: 1000, maxRetries: 0, retryDelayMs: 0, batchSize: 16,
  retrievalCandidateLimit: 20,
};
const token = (value = 'access-token') => new Response(JSON.stringify({
  access_token: value, expires_at: Date.now() + 1800_000,
}));
const vectors = (value = [1, ...Array<number>(1023).fill(0)]) => new Response(JSON.stringify({
  data: [{ index: 0, embedding: value }],
}));
const service = (overrides: Partial<EmbeddingEnvType> = {}) => new EmbeddingService({
  getOrThrow: () => ({ ...config, ...overrides }),
} as unknown as ConfigService);

describe('GigaChat embeddings', () => {
  afterEach(() => jest.restoreAllMocks());

  it.each(['url', 'authUrl'] as const)('does not contact a default host when %s is missing', async (name) => {
    const http = jest.spyOn(globalThis, 'fetch');
    await expect(service({ [name]: '' }).embedQuery('query')).rejects.toThrow('GIGACHAT_BASE_URL');
    expect(http).not.toHaveBeenCalled();
  });

  it('shares one OAuth request, caches the token and sends plain query/document text', async () => {
    const http = jest.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(token())
      .mockResolvedValueOnce(vectors())
      .mockResolvedValueOnce(vectors());
    const client = service();
    const result = await Promise.all([client.embedQuery(' Запрос '), client.embedDocument('Документ')]);
    expect(result[0]?.values).toHaveLength(1024);
    expect(http).toHaveBeenCalledTimes(3);
    expect(http.mock.calls[0]?.[1]).toEqual(expect.objectContaining({
      body: 'scope=GIGACHAT_API_CORP',
      headers: expect.objectContaining({ Authorization: 'Basic test-credentials', RqUID: expect.any(String) }),
    }));
    for (const [index, text] of [[1, 'Запрос'], [2, 'Документ']] as const) {
      const request = http.mock.calls[index]?.[1];
      expect(JSON.parse(request?.body as string)).toEqual({ model: 'Embeddings-2', input: [text] });
      expect(request?.headers).toEqual(expect.objectContaining({ Authorization: 'Bearer access-token' }));
    }
  });

  it('refreshes once after a rejected token', async () => {
    const http = jest.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(token('old'))
      .mockResolvedValueOnce(new Response('', { status: 401 }))
      .mockResolvedValueOnce(token('new'))
      .mockResolvedValueOnce(vectors());
    await service().embedQuery('query');
    expect(http.mock.calls[3]?.[1]?.headers).toEqual(expect.objectContaining({ Authorization: 'Bearer new' }));
    expect(http).toHaveBeenCalledTimes(4);
  });

  it('does not loop when refreshed credentials are also rejected', async () => {
    const http = jest.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(token())
      .mockResolvedValueOnce(new Response('', { status: 401 }))
      .mockResolvedValueOnce(token('new'))
      .mockResolvedValueOnce(new Response('', { status: 401 }));
    await expect(service().embedQuery('query')).rejects.toThrow('HTTP 401');
    expect(http).toHaveBeenCalledTimes(4);
  });

  it('rejects a mismatched vector space instead of truncating GigaChat vectors', async () => {
    jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce(token())
      .mockResolvedValueOnce(vectors(Array<number>(1536).fill(1)));
    await expect(service().embedQuery('query')).rejects.toThrow('1536 dimensions');
  });

  it('does not expose OAuth response bodies on failure', async () => {
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('secret from upstream', { status: 403 }));
    await expect(service().embedQuery('query')).rejects.toThrow('HTTP 403');
  });

  it('retries transport errors but reuses the OAuth token', async () => {
    const http = jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce(token())
      .mockResolvedValueOnce(new Response('', { status: 503 }))
      .mockRejectedValueOnce(new TypeError('network reset'))
      .mockResolvedValueOnce(vectors());
    await expect(service({ maxRetries: 2 }).embedQuery('query')).resolves.toBeDefined();
    expect(http).toHaveBeenCalledTimes(4);
    expect(http.mock.calls.filter(([url]) => url === config.authUrl)).toHaveLength(1);
  });

  it.each([
    [Array<number>(1024).fill(0), 'zero norm'],
    [['not-a-number', ...Array<number>(1023).fill(0)], 'non-finite'],
  ])('rejects invalid vectors', async (vector, message) => {
    jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce(token()).mockResolvedValueOnce(
      new Response(JSON.stringify({ data: [{ index: 0, embedding: vector }] }))
    );
    await expect(service().embedQuery('query')).rejects.toThrow(message);
  });

  it('restores batch order and normalizes without truncation', async () => {
    jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce(token()).mockResolvedValueOnce(
      new Response(JSON.stringify({ data: [
        { index: 1, embedding: [0, 5, ...Array<number>(1022).fill(0)] },
        { index: 0, embedding: [3, 4, ...Array<number>(1022).fill(0)] },
      ] }))
    );
    const result = await service().embedDocuments(['first', 'second']);
    expect(result[0].values.slice(0, 2)).toEqual([0.6, 0.8]);
    expect(result[1].values.slice(0, 2)).toEqual([0, 1]);
    expect(result.every((item) => 1024 === item.values.length)).toBe(true);
  });

  it('embeds every part of a long document and normalizes the pooled vector', async () => {
    const batches: string[][] = [];
    jest.spyOn(globalThis, 'fetch').mockImplementation(async (url, options) => {
      if (url === config.authUrl) return token();
      const input = JSON.parse(options?.body as string).input as string[];
      batches.push(input);
      return new Response(JSON.stringify({ data: input.map((text, index) => ({
        index, embedding: [text.includes('я') ? 1 : 0, text.includes('x') ? 1 : 0,
          ...Array<number>(1022).fill(0)],
      })) }));
    });
    const text = 'я'.repeat(500) + 'x'.repeat(9000);
    const result = await service().embedDocument(text);
    expect(batches.length).toBeGreaterThan(1);
    expect(batches.flat().join('')).toBe(text);
    expect(batches.flat().every((chunk) => Buffer.byteLength(chunk) <= 400)).toBe(true);
    expect(result.values[0]).toBeGreaterThan(0);
    expect(result.values[1]).toBeGreaterThan(0);
    expect(result.values.reduce((sum, value) => sum + value * value, 0)).toBeCloseTo(1);
  });
});
