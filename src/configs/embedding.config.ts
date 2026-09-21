import { registerAs } from '@nestjs/config';
import { EmbeddingEnvType, EmbeddingProviderMode } from './types';

export const DEFAULT_RETRIEVAL_INSTRUCTION =
  'Given a user request describing the desired AI benchmark, retrieve the most relevant benchmark or test description.';

const positiveInteger = (
  value: string | undefined,
  fallback: number
): number => {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
};

const providerMode = (): EmbeddingProviderMode => {
  const configured = process.env.EMBEDDING_PROVIDER?.trim();

  if ('mock' === configured || 'gigachat' === configured || 'openai-compatible' === configured) {
    return configured;
  }

  if (configured) {
    throw new Error(
      'EMBEDDING_PROVIDER must be "mock", "gigachat" or "openai-compatible".'
    );
  }

  return 'gigachat';
};

export default registerAs('embedding', (): EmbeddingEnvType => {
  const provider = providerMode();
  const model = process.env.EMBEDDING_MODEL?.trim() ||
    ('mock' === provider
      ? 'mock-hashed-bow-v1'
      : 'gigachat' === provider ? 'Embeddings-2' : 'Qwen/Qwen3-Embedding-8B');
  const dimensions = positiveInteger(
    process.env.EMBEDDING_DIMENSIONS,
    'openai-compatible' === provider ? 1_536 : 1_024
  );

  return {
    provider,
    url: process.env.EMBEDDING_URL?.trim() || ('gigachat' === provider
      ? `${(process.env.GIGACHAT_BASE_URL?.trim() || 'https://gigachat.devices.sberbank.ru/api/v1').replace(/\/$/, '')}/embeddings`
      : ''),
    apiKey: process.env.EMBEDDING_API_KEY?.trim() || '',
    credentials: process.env.GIGACHAT_CREDENTIALS?.trim() ?? '',
    authUrl: process.env.GIGACHAT_AUTH_URL?.trim() || 'https://ngw.devices.sberbank.ru:9443/api/v2/oauth',
    scope: process.env.GIGACHAT_SCOPE?.trim() || 'GIGACHAT_API_CORP',
    model,
    specId:
      process.env.EMBEDDING_SPEC_ID?.trim() ||
      `${provider}:${model}:benchmark-test-document-v1:dim-${dimensions}:l2${'gigachat' === provider ? ':chunk400b-mean-v1' : ''}`,
    dimensions,
    sourceDimensions: positiveInteger(
      process.env.EMBEDDING_SOURCE_DIMENSIONS,
      'openai-compatible' === provider ? 4_096 : dimensions
    ),
    queryInstruction:
      process.env.RETRIEVAL_INSTRUCTION?.trim() ||
      DEFAULT_RETRIEVAL_INSTRUCTION,
    timeoutMs: positiveInteger(process.env.EMBEDDING_TIMEOUT_MS, 120_000),
    maxRetries: nonNegativeInteger(process.env.EMBEDDING_MAX_RETRIES, 2),
    retryDelayMs: nonNegativeInteger(
      process.env.EMBEDDING_RETRY_DELAY_MS,
      250
    ),
    retrievalCandidateLimit: positiveInteger(
      process.env.RETRIEVAL_CANDIDATE_LIMIT,
      20
    ),
    batchSize: positiveInteger(process.env.EMBEDDING_BATCH_SIZE, 16),
  };
});

function nonNegativeInteger(
  value: string | undefined,
  fallback: number
): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : fallback;
}
