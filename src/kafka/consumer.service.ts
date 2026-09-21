import { Injectable, Logger, OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Consumer, ConsumerSubscribeTopics, ConsumerRunConfig, Kafka } from 'kafkajs';
import { KafkaEnvType } from '@/configs/types';


@Injectable()
export class ConsumerService implements OnApplicationShutdown {
  private readonly logger = new Logger(ConsumerService.name);
  private readonly consumers: Consumer[] = [];
  private readonly connectedConsumers = new Set<Consumer>();
  private readonly consumerGroupId: string;
  private readonly kafka: Kafka;

  constructor(configService: ConfigService) {
    const config = configService.getOrThrow<KafkaEnvType>('kafka');

    this.kafka = new Kafka({
      clientId: `${config.clientId}-consumer`,
      brokers: config.brokers,
      connectionTimeout: config.connectionTimeoutMs,
      requestTimeout: config.requestTimeoutMs,
    });

    this.consumerGroupId = config.consumerGroupId;
  }

  async consume(
    subscription: ConsumerSubscribeTopics,
    config: ConsumerRunConfig
  ) {
    const consumer = this.kafka.consumer({
      groupId: this.consumerGroupId,
      allowAutoTopicCreation: false,
    });

    consumer.on(consumer.events.CONNECT, () => {
      this.connectedConsumers.add(consumer);
    });
    consumer.on(consumer.events.DISCONNECT, () => {
      this.connectedConsumers.delete(consumer);
    });
    consumer.on(consumer.events.CRASH, () => {
      this.connectedConsumers.delete(consumer);
    });

    try {
      await consumer.connect();
      await consumer.subscribe(subscription);
      await consumer.run(config);

      this.consumers.push(consumer);
      this.logger.log(
        `Kafka consumer connected: groupId=${this.consumerGroupId}`
      );
    } catch (err) {
      await consumer.disconnect();
      throw err;
    }
  }

  async onApplicationShutdown() {
    for (const consumer of this.consumers) {
      await consumer.disconnect();
    }

    this.connectedConsumers.clear();

    this.logger.log('Kafka consumers disconnected');
  }

  /** Readiness требует хотя бы один подключённый business consumer. */
  isConnected(): boolean {
    return this.connectedConsumers.size > 0;
  }
}
