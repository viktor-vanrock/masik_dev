import { registerAs } from '@nestjs/config';
import { EmbeddingEnvType } from './types';

// GigaChat stays pinned. EMBEDDING_MODEL, EMBEDDING_DIMENSIONS, EMBEDDING_URL
// and EMBEDDING_API_KEY select the model only when EMBEDDING_PROVIDER=qwen.
export const GIGACHAT_SEARCH_CONFIG = {
  provider: 'gigachat',
  model: 'Embeddings-2',
  dimensions: 1024,
  sourceDimensions: 1024,
  specId: 'gigachat:Embeddings-2:benchmark-test-document-v1:dim-1024:l2:whole-input-v1',
  timeoutMs: 120_000,
  maxRetries: 2,
  retryDelayMs: 250,
  retrievalCandidateLimit: 20,
  batchSize: 16,
} as const;

export const QWEN3_SEARCH_CONFIG = {
  provider: 'qwen',
  model: 'qwen/qwen3-embedding-8b',
  dimensions: 4096,
  sourceDimensions: 4096,
  queryInstruction: 'Instruct: Given a user request, retrieve the relevant benchmark description\nQuery:',
  timeoutMs: 120_000,
  maxRetries: 2,
  retryDelayMs: 250,
  retrievalCandidateLimit: 20,
  batchSize: 8,
} as const;

const QWEN_GATEWAY = 'https://or.crbrcloud.ru/api/v1';

export function embeddingSpecId(model: string, dimensions: number): string {
  const slug = model.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return `openai:${slug || 'embedding'}:benchmark-test-document-v1:dim-${dimensions}:l2:whole-input-v1`;
}

export function assertQwenDimensions(dimensions: number, sourceDimensions = dimensions): void {
  if (
    !Number.isInteger(dimensions) ||
    dimensions < 32 ||
    dimensions > 8192 ||
    dimensions !== sourceDimensions
  ) {
    throw new Error('EMBEDDING_DIMENSIONS must be an integer from 32 to 8192.');
  }
}

function qwenDimensions(): number {
  const raw = process.env.EMBEDDING_DIMENSIONS?.trim();
  if (!raw) return QWEN3_SEARCH_CONFIG.dimensions;
  const value = Number(raw);
  assertQwenDimensions(value);
  return value;
}

export default registerAs('embedding', (): EmbeddingEnvType => {
  const configured = process.env.EMBEDDING_PROVIDER?.trim();
  if (configured && !['mock', 'gigachat', 'openai-compatible', 'qwen'].includes(configured)) {
    throw new Error('EMBEDDING_PROVIDER must be qwen, gigachat, or mock (local tests only).');
  }
  if ('mock' === configured) {
    return {
      ...GIGACHAT_SEARCH_CONFIG,
      provider: 'mock', url: '', apiKey: '', queryInstruction: '',
      model: 'mock-hashed-bow-v1',
      specId: 'mock-hashed-bow-v1:benchmark-test-document-v1:dim-1536:l2',
      dimensions: 1536, sourceDimensions: 4096, batchSize: 32,
    };
  }
  if ('qwen' === configured) {
    const model = process.env.EMBEDDING_MODEL?.trim() || QWEN3_SEARCH_CONFIG.model;
    const dimensions = qwenDimensions();
    const baseUrl = (process.env.EMBEDDING_URL?.trim() || QWEN_GATEWAY).replace(/\/+$/, '');
    return {
      ...QWEN3_SEARCH_CONFIG,
      model,
      dimensions,
      sourceDimensions: dimensions,
      specId: embeddingSpecId(model, dimensions),
      queryInstruction: /qwen/i.test(model) ? QWEN3_SEARCH_CONFIG.queryInstruction : '',
      url: baseUrl.endsWith('/embeddings') ? baseUrl : `${baseUrl}/embeddings`,
      apiKey: process.env.EMBEDDING_API_KEY?.trim() || '',
      credentials: '', authUrl: '', scope: '',
    };
  }
  // openai-compatible is a legacy deployment value, not an available transport.
  // Only GIGACHAT_* connection settings are read for the GigaChat provider.
  const baseUrl = (process.env.GIGACHAT_BASE_URL?.trim() || '').replace(/\/+$/, '');
  return {
    ...GIGACHAT_SEARCH_CONFIG,
    url: baseUrl ? `${baseUrl}/embeddings` : '',
    credentials: process.env.GIGACHAT_CREDENTIALS?.trim() || '',
    authUrl: process.env.GIGACHAT_AUTH_URL?.trim() || '',
    scope: process.env.GIGACHAT_SCOPE?.trim() || 'GIGACHAT_API_CORP',
    apiKey: '', queryInstruction: '',
  };
});
