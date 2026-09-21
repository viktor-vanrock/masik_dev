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
      THIRD_PARTY_API_KEY: 'vault-service',
    };
    for (const key of ['NODE_ENV', 'AGENT_MODE', 'EMBEDDING_PROVIDER']) delete process.env[key];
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

  it.each(['GIGACHAT_CREDENTIALS', 'THIRD_PARTY_API_KEY'])('rejects missing %s without a fallback', (name) => {
    delete process.env[name];
    expect(() => assertEnvConfig(resolvedRuntimeConfig())).toThrow(name);
  });

  it('loads and trims secrets from environment', () => {
    process.env.GIGACHAT_CREDENTIALS = ' override-gigachat ';
    process.env.THIRD_PARTY_API_KEY = ' override-service ';
    expect(embeddingConfig().credentials).toBe('override-gigachat');
    expect(agentConfig().apiKey).toBe('override-service');
  });

  it.each(['GIGACHAT_CREDENTIALS', 'THIRD_PARTY_API_KEY'])('rejects explicitly empty %s', (name) => {
    process.env[name] = ' ';
    expect(() => assertEnvConfig(resolvedRuntimeConfig())).toThrow(name);
  });

  it.each([undefined, 'dev', 'development', 'production'])('never infers mock from NODE_ENV=%s', (env) => {
    if (env) process.env.NODE_ENV = env;
    expect(agentConfig().mode).toBe('ws');
    expect(embeddingConfig().provider).toBe('gigachat');
  });

  it('keeps explicit local mocks available', () => {
    process.env.AGENT_MODE = 'mock';
    process.env.EMBEDDING_PROVIDER = 'mock';
    expect(agentConfig().mode).toBe('mock');
    expect(embeddingConfig().provider).toBe('mock');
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
    expect(() => assertEnvConfig(config('ws', 'token', 'mock'))).toThrow('EMBEDDING_PROVIDER=mock');
    expect(() => assertEnvConfig(config())).not.toThrow();
  });
});
