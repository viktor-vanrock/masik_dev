export const KAFKA_TOPICS = {
  /**
   * Catalogue производит команды, Interviewer их читает.
   * Kafka key: requestId.
   */
  recommendationRequests: 'catalogue.recommendation.rerank.request.v2',

  /**
   * Interviewer производит результаты, Catalogue их читает.
   * Kafka key: requestId.
   */
  recommendationResults: 'interviewer.recommendation.rerank.result.v2',

  /**
   * Catalogue складывает сюда входящие записи, которые не удалось
   * обработать после ограниченного числа технических попыток.
   */
  recommendationResultsDeadLetter:
    'catalogue.recommendation.rerank.result.dlq.v2',
} as const;
