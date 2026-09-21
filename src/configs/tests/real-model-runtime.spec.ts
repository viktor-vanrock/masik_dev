import { ConfigService } from '@nestjs/config';
import agentConfig from '../agent.config';
import { assertEnvConfig } from '../assertEnvConfig';
import embeddingConfig from '../embedding.config';

describe('Real model runtime configuration', () => {
  const original = process.env;
  beforeEach(() => {
    process.env = {
      ...original,
      GIGACHAT_CREDENTIALS: 'vault-gigachat',
      GIGACHAT_BASE_URL: 'https://gigachat.test/api/v1',
      GIGACHAT_AUTH_URL: 'https://auth.test/oauth',
      THIRD_PARTY_API_KEY: 'vault-service',
    };
    for (const key of ['NODE_ENV', 'AGENT_MODE', 'EMBEDDING_PROVIDER',
      'EMBEDDING_URL']) delete process.env[key];
  });
  afterEach(() => { process.env = original; });

  function resolvedRuntimeConfig() {
    const values: Record<string, unknown> = {
      nodeEnv: 'production', jwtAccessSecret: 'test-secret', jwtAccessExpire: '7d',
      agent: agentConfig(), embedding: embeddingConfig(),
    };
    return { get: (name: string) => values[name] } as ConfigService;
  }

  it('starts with Vault credentials', () => {
    expect(agentConfig().apiKey).toBe('vault-service');
    expect(embeddingConfig().credentials).toBe('vault-gigachat');
    expect(() => assertEnvConfig(resolvedRuntimeConfig())).not.toThrow();
  });

  it.each(['THIRD_PARTY_API_KEY'])('rejects missing %s without a fallback', (name) => {
    delete process.env[name];
    expect(() => assertEnvConfig(resolvedRuntimeConfig())).toThrow(name);
  });

  it('loads and trims secrets from environment', () => {
    process.env.GIGACHAT_CREDENTIALS = ' override-gigachat ';
    process.env.THIRD_PARTY_API_KEY = ' override-service ';
    expect(embeddingConfig().credentials).toBe('override-gigachat');
    expect(agentConfig().apiKey).toBe('override-service');
  });

  it.each(['THIRD_PARTY_API_KEY'])('rejects explicitly empty %s', (name) => {
    process.env[name] = ' ';
    expect(() => assertEnvConfig(resolvedRuntimeConfig())).toThrow(name);
  });

  it.each([undefined, 'dev', 'development', 'production'])('never infers mock from NODE_ENV=%s', (env) => {
    if (env) process.env.NODE_ENV = env;
    expect(agentConfig().mode).toBe('ws');
    expect(embeddingConfig().provider).toBe('gigachat');
  });

  it.each(['', 'http://unavailable.test', 'not-a-url'])(
    'ignores legacy EMBEDDING_URL for GigaChat: %s', (url) => {
      process.env.EMBEDDING_URL = url;
      delete process.env.GIGACHAT_CREDENTIALS;
      expect(embeddingConfig().url).toBe('https://gigachat.test/api/v1/embeddings');
      expect(() => assertEnvConfig(resolvedRuntimeConfig())).not.toThrow();
    }
  );

  it.each(['GIGACHAT_BASE_URL', 'GIGACHAT_AUTH_URL'])('validates %s for GigaChat', (name) => {
    for (const value of ['http://example.test', 'not-a-url']) {
      process.env[name] = value;
      expect(() => assertEnvConfig(resolvedRuntimeConfig())).toThrow(`${name} must be a valid HTTPS URL.`);
    }
    process.env[name] = 'https://unavailable.test/api/v1/';
    expect(() => assertEnvConfig(resolvedRuntimeConfig())).not.toThrow();
  });

  it('uses the configured GigaChat base URL even with an embedding override', () => {
    process.env.GIGACHAT_BASE_URL = 'https://gigachat.test/api/v1/';
    process.env.EMBEDDING_URL = 'http://legacy.test/embeddings';
    expect(embeddingConfig().url).toBe('https://gigachat.test/api/v1/embeddings');
  });

  it('has no embedded URLs or token and allows text fallback without model settings', () => {
    delete process.env.GIGACHAT_BASE_URL;
    delete process.env.GIGACHAT_AUTH_URL;
    delete process.env.GIGACHAT_CREDENTIALS;
    expect(embeddingConfig()).toEqual(expect.objectContaining({
      url: '', baseUrl: '', authUrl: '', credentials: '',
    }));
    expect(() => assertEnvConfig(resolvedRuntimeConfig())).not.toThrow();
  });

  it('ignores all retired search variables, including stale model and dimensions', () => {
    const baseline = embeddingConfig();
    Object.assign(process.env, {
      EMBEDDING_PROVIDER: 'openai-compatible',
      EMBEDDING_URL: 'http://legacy-embedding.test/v1/embeddings',
      EMBEDDING_API_KEY: 'legacy-key',
      EMBEDDING_MODEL: 'Qwen/Qwen3-Embedding-8B',
      EMBEDDING_SPEC_ID: 'Qwen-Qwen3-Embedding-8B:benchmark-test-document-v1:dim-1536:l2',
      EMBEDDING_DIMENSIONS: '1536', EMBEDDING_SOURCE_DIMENSIONS: '4096',
      EMBEDDING_TIMEOUT_MS: '120000', EMBEDDING_MAX_RETRIES: '2',
      EMBEDDING_RETRY_DELAY_MS: '250', EMBEDDING_BATCH_SIZE: '32',
      RETRIEVAL_CANDIDATE_LIMIT: '20', RERANKER_PROVIDER: 'qwen-compatible',
      RERANKER_URL: 'http://legacy-reranker.test/v1/rerank', RERANKER_API_KEY: '',
      RERANKER_MODEL: 'Qwen/Qwen3-Reranker-8B', RERANKER_TIMEOUT_MS: '120000',
      RERANKER_MAX_DOCUMENTS: '100', RERANKER_FALLBACK_TO_VECTOR: 'true',
    });
    expect(embeddingConfig()).toEqual(baseline);
    expect(embeddingConfig()).toEqual(expect.objectContaining({
      provider: 'gigachat', model: 'Embeddings-2', dimensions: 1024,
      sourceDimensions: 1024, batchSize: 16,
    }));
    expect(() => assertEnvConfig(resolvedRuntimeConfig())).not.toThrow();
    for (const key of Object.keys(process.env)) {
      if (key.startsWith('EMBEDDING_') || key.startsWith('RERANKER_') || 'RETRIEVAL_CANDIDATE_LIMIT' === key) {
        process.env[key] = 'invalid-retired-value';
      }
    }
    expect(embeddingConfig()).toEqual(baseline);
    expect(() => assertEnvConfig(resolvedRuntimeConfig())).not.toThrow();
  });

  function config(mode = 'ws', key = 'service-token', provider = 'gigachat') {
    const values: Record<string, unknown> = {
      nodeEnv: 'production', jwtAccessSecret: 'test-secret', jwtAccessExpire: '7d',
      agent: { ...agentConfig(), mode, wsUrl: 'ws://factory:8000/ws/interviewer', apiKey: key },
      embedding: { ...embeddingConfig(), provider, credentials: 'test-credentials' },
    };
    return { get: (name: string) => values[name] } as ConfigService;
  }

  it('rejects missing Factory credentials and production mocks', () => {
    expect(() => assertEnvConfig(config('ws', ' '))).toThrow('THIRD_PARTY_API_KEY');
    expect(() => assertEnvConfig(config('mock'))).toThrow('AGENT_MODE=mock');
    expect(() => assertEnvConfig(config('ws', 'token', 'mock'))).toThrow('Mock embeddings are not allowed in production.');
    expect(() => assertEnvConfig(config())).not.toThrow();
  });
});
