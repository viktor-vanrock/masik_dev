import { Injectable } from '@nestjs/common';
import { OutboxMessage } from '@/generated/prisma/client';
import { PrismaService } from '@/prisma/prisma.service';
import { FindPendingOutboxMessagesParams, IOutboxRepository, MarkOutboxMessageFailedParams, MarkOutboxMessagePublishedParams } from './outbox.repository.interface';

@Injectable()
export class OutboxRepository implements IOutboxRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findPending(params: FindPendingOutboxMessagesParams): Promise<OutboxMessage[]> {
    return this.prisma.outboxMessage.findMany({
      where: {
        // null означает: Kafka ещё не подтвердила публикацию.
        publishedAt: null,

        // Не трогаем сообщения, для которых еще действует retry delay
        availableAt: {
          lte: params.availableBefore,
        },
      },

      orderBy: [
        {
          createdAt: 'asc',
        },
        {
          id: 'asc',
        },
      ],

      take: params.limit,
    });
  }

  async markPublished(params: MarkOutboxMessagePublishedParams): Promise<boolean> {
    const result = await this.prisma.outboxMessage.updateMany({
      where: {
        id: params.id,

        // Уже опубликованную строку повторно не изменяем
        publishedAt: null,
      },
      data: {
        publishedAt: params.publishedAt,

        // Предыдущая ошибка больше не актуальна
        lastError: null,
      },
    });

    return 1 === result.count;
  }

  async markFailed(params: MarkOutboxMessageFailedParams): Promise<boolean> {
    const result = await this.prisma.outboxMessage.updateMany({
      where: {
        id: params.id,

        // Не портим строку, если другой publisher уже ее опубликовал
        publishedAt: null,
      },
      data: {
        attempts: {
          increment: 1,
        },
        availableAt: params.availableAt,
        lastError: params.lastError,
      },
    });

    return 1 === result.count;
  }
}
