export type EnvType = {
  nodeEnv: string;
  jwtAccessSecret: string;
  jwtRefreshSecret: string;
  jwtAccessExpire: string;
  jwtRefreshExpire: string;
  trustedOrigins: string[];
  originTrustForwardedHeaders: boolean;
};

export type AdminUserEnvType = {
  seedEnabled: boolean;
  username: string;
  email: string;
  password: string;
};

export type DatabaseEnvType = {
  host: string;
  port: number;
  username: string;
  password: string;
  name: string;
  url: string;
};

export type RedisEnvType = {
  password: string;
  host: string;
  port: number;
};

export type AgentMode = 'mock' | 'ws';

export type AgentEnvType = {
  mode: AgentMode;
  wsUrl: string;
  selectionUrl?: string;
  selectionTimeoutMs?: number;
  apiKey: string;
  reconnectInitialDelayMs: number;
  reconnectMaxDelayMs: number;
  reconnectMaxAttempts: number;
  heartbeatIntervalMs: number;
  heartbeatTimeoutMs: number;
};

export type VaultEnvType = {
  address: string;
  token: string;
  tokenFile: string;
  namespace: string;
  transitMount: string;
  hmacKeyName: string;
  timeoutMs: number;
};

/** Legacy Kafka infrastructure is not used by benchmark recommendations. */
export type KafkaEnvType = {
  clientId: string;
  brokers: string[];
  consumerGroupId: string;
  connectionTimeoutMs: number;
  requestTimeoutMs: number;
  consumerRestartDelayMs: number;
  consumerMaxProcessingAttempts: number;
  recommendationMaxAttempts: number;
  recommendationRetryBaseDelayMs: number;
  recommendationRetryMaxDelayMs: number;
};

export type EmbeddingProviderMode = 'mock' | 'gigachat' | 'openai-compatible';

export type EmbeddingEnvType = {
  provider: EmbeddingProviderMode;
  url: string;
  apiKey: string;
  model: string;
  specId: string;
  credentials?: string;
  authUrl?: string;
  scope?: string;
  dimensions: number;
  sourceDimensions: number;
  queryInstruction: string;
  timeoutMs: number;
  maxRetries: number;
  retryDelayMs: number;
  retrievalCandidateLimit: number;
  batchSize: number;
};
