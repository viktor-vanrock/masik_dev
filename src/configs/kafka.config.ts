import { registerAs } from '@nestjs/config';
import { KafkaEnvType } from './types';

export default registerAs('kafka', (): KafkaEnvType => ({
  clientId: process.env.KAFKA_CLIENT_ID?.trim() || 'benchmark-catalog',
  brokers: parseBrokers(process.env.KAFKA_BROKERS),
  consumerGroupId:
    process.env.KAFKA_CONSUMER_GROUP_ID?.trim() ||
    'benchmark-catalog-recommendation-rerank-results-v2',
  connectionTimeoutMs: parsePositiveInteger(
    process.env.KAFKA_CONNECTION_TIMEOUT_MS,
    5_000
  ),
  requestTimeoutMs: parsePositiveInteger(
    process.env.KAFKA_REQUEST_TIMEOUT_MS,
    30_000
  ),
  consumerRestartDelayMs: parsePositiveInteger(
    process.env.KAFKA_CONSUMER_RESTART_DELAY_MS,
    5_000
  ),
  consumerMaxProcessingAttempts: parsePositiveInteger(
    process.env.KAFKA_CONSUMER_MAX_PROCESSING_ATTEMPTS,
    5
  ),
  recommendationMaxAttempts: parsePositiveInteger(
    process.env.KAFKA_RECOMMENDATION_MAX_ATTEMPTS,
    3
  ),
  recommendationRetryBaseDelayMs: parsePositiveInteger(
    process.env.KAFKA_RECOMMENDATION_RETRY_BASE_DELAY_MS,
    5_000
  ),
  recommendationRetryMaxDelayMs: parsePositiveInteger(
    process.env.KAFKA_RECOMMENDATION_RETRY_MAX_DELAY_MS,
    60_000
  ),
}));

const parseBrokers = (value: string | undefined): string[] => {
  return (value ?? 'localhost:9092')
    .split(',')
    .map((broker) => broker.trim())
    .filter(Boolean);
};

/**
 * Некорректное необязательное значение не должно превращать retry в NaN.
 * Строгую проверку обязательных секретов выполняет assertEnvConfig,
 * а для числовых Kafka-настроек безопасно используем документированный default.
 */
const parsePositiveInteger = (
  value: string | undefined,
  fallback: number
): number => {
  const parsed = Number(value);

  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
};
