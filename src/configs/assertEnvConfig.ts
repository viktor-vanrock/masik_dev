import { ConfigService } from '@nestjs/config';
import ms, { StringValue } from 'ms';
import { AgentEnvType, EmbeddingEnvType } from './types';

const assertTrustedOrigin = (value: string): void => {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('TRUSTED_ORIGINS contains an invalid entry: expected an exact http(s) origin.');
  }

  const pathnameOk = '' === url.pathname || '/' === url.pathname;
  const protocolOk = 'http:' === url.protocol || 'https:' === url.protocol;

  if (
    !protocolOk ||
    !url.host ||
    '' !== url.username ||
    '' !== url.password ||
    '' !== url.search ||
    '' !== url.hash ||
    !pathnameOk
  ) {
    throw new Error('TRUSTED_ORIGINS contains an invalid entry: expected an exact http(s) origin without credentials, path, query, or hash.');
  }
};

export function assertEnvConfig(configService: ConfigService): void {
  const jwtAccessSecret = configService.get<string>('jwtAccessSecret');
  if (!jwtAccessSecret || 0 === jwtAccessSecret.trim().length) {
    throw new Error('JWT_ACCESS_SECRET is required: set a non-empty value.');
  }

  const jwtAccessExpire = configService.get<StringValue>('jwtAccessExpire');
  const duration = jwtAccessExpire ? ms(jwtAccessExpire) : undefined;
  if ('number' !== typeof duration || !Number.isFinite(duration) || duration <= 0) {
    throw new Error('JWT_ACCESS_EXPIRE is invalid: expected a positive duration such as "7d".');
  }

  const trustedOrigins = configService.get<string[]>('trustedOrigins') ?? [];
  for (const value of trustedOrigins) {
    assertTrustedOrigin(value);
  }

  const agent = configService.get<AgentEnvType>('agent');
  if (!agent) {
    throw new Error('Interviewer configuration is missing.');
  }
  if (
    'production' === configService.get<string>('nodeEnv') &&
    'mock' === agent.mode
  ) {
    throw new Error('AGENT_MODE=mock is not allowed in production.');
  }
  if ('ws' === agent.mode) {
    if (!agent.apiKey.trim()) {
      throw new Error('THIRD_PARTY_API_KEY is required when AGENT_MODE=ws.');
    }
    try {
      const interviewerUrl = new URL(agent.wsUrl);
      if (!['ws:', 'wss:'].includes(interviewerUrl.protocol)) {
        throw new Error('unsupported protocol');
      }
    } catch {
      throw new Error(
        'THIRD_PARTY_WS_URL must be a valid WS(S) URL when AGENT_MODE=ws.'
      );
    }
  }

  const embedding = configService.get<EmbeddingEnvType>('embedding');
  if (!embedding) {
    throw new Error('Embedding configuration is missing.');
  }

  if (
    'production' === configService.get<string>('nodeEnv') &&
    'mock' === embedding.provider
  ) {
    throw new Error(
      'EMBEDDING_PROVIDER=mock is not allowed in production.'
    );
  }

  if ('mock' !== embedding.provider) {
    if (!embedding.url) {
      throw new Error(
        'EMBEDDING_URL is required for the configured provider.'
      );
    }

    if (!embedding.model) {
      throw new Error(
        'EMBEDDING_MODEL is required for the configured provider.'
      );
    }

    try {
      const embeddingUrl = new URL(embedding.url);
      if (!['http:', 'https:'].includes(embeddingUrl.protocol)) {
        throw new Error('unsupported protocol');
      }
    } catch {
      throw new Error('EMBEDDING_URL must be a valid HTTP(S) URL.');
    }
  }

  if ('gigachat' === embedding.provider) {
    if (!embedding.credentials || !embedding.scope) {
      throw new Error('GIGACHAT_CREDENTIALS and GIGACHAT_SCOPE are required.');
    }
    try {
      if (new URL(embedding.authUrl ?? '').protocol !== 'https:') throw new Error();
      if (new URL(embedding.url).protocol !== 'https:') throw new Error();
    } catch {
      throw new Error('GigaChat auth and embedding URLs must use HTTPS.');
    }
    if (embedding.dimensions !== 1024 || embedding.sourceDimensions !== 1024) {
      throw new Error('GigaChat Embeddings-2 requires exactly 1024 dimensions.');
    }
    if (embedding.model !== 'Embeddings-2') {
      throw new Error('GigaChat retrieval currently supports Embeddings-2.');
    }
  }
  if (embedding.dimensions < 1 || embedding.sourceDimensions < embedding.dimensions) {
    throw new Error('Invalid embedding dimensions.');
  }
  if (embedding.retrievalCandidateLimit > 100) {
    throw new Error('RETRIEVAL_CANDIDATE_LIMIT cannot exceed 100.');
  }
}
