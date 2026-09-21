import { registerAs } from '@nestjs/config';
import { EmbeddingEnvType } from './types';

// Search model and tuning belong to the release, never to legacy Vault entries.
export const GIGACHAT_SEARCH_CONFIG = {
  provider: 'gigachat',
  model: 'Embeddings-2',
  dimensions: 1024,
  sourceDimensions: 1024,
  specId: 'gigachat:Embeddings-2:benchmark-test-document-v1:dim-1024:l2:chunk400b-mean-v1',
  timeoutMs: 120_000,
  maxRetries: 2,
  retryDelayMs: 250,
  retrievalCandidateLimit: 20,
  batchSize: 16,
} as const;

export default registerAs('embedding', (): EmbeddingEnvType => {
  const baseUrl = (process.env.GIGACHAT_BASE_URL?.trim() ||
    'https://gigachat.devices.sberbank.ru/api/v1').replace(/\/$/, '');
  return {
    ...GIGACHAT_SEARCH_CONFIG,
    url: `${baseUrl}/embeddings`,
    baseUrl,
    credentials: process.env.GIGACHAT_CREDENTIALS?.trim() ?? '',
    authUrl: process.env.GIGACHAT_AUTH_URL?.trim() || 'https://ngw.devices.sberbank.ru:9443/api/v2/oauth',
    scope: process.env.GIGACHAT_SCOPE?.trim() || 'GIGACHAT_API_CORP',
  };
});
