import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma } from '@/generated/prisma/client';
import { PrismaService } from '@/prisma/prisma.service';
import { ConversationsGateway } from './conversations.gateway';
import { ConversationsService } from './conversations.service';
import { ListAdminConversationsDto, TransferConversationDto } from './dto/adminConversations.dto';

type AdminConversation = {
  id: string; title: string | null; status: 'completed'; isArchived: boolean; pinnedDate: Date | null;
  createdAt: Date; updatedAt: Date; ownerId: string; username: string; role: string;
};

@Injectable()
export class AdminConversationsService {
  private readonly logger = new Logger(AdminConversationsService.name);

  constructor(private readonly prisma: PrismaService, private readonly conversations: ConversationsService,
    private readonly gateway: ConversationsGateway) {}

  async list(query: ListAdminConversationsDto, actorId: string) {
    const actor = await this.prisma.user.findUnique({ where: { id: actorId }, select: { role: true } });
    if ('SUPERUSER' !== actor?.role) throw new ForbiddenException();
    const offset = (query.page - 1) * query.limit;
    if (!Number.isSafeInteger(offset)) throw new BadRequestException('Invalid page');
    const search = query.search?.trim();
    const pattern = search ? `%${search.replace(/[\\%_]/g, '\\$&')}%` : null;
    const where = Prisma.sql`c.status = 'completed' AND c.is_deleted = false ${search
      ? Prisma.sql`AND (c.title ILIKE ${pattern} OR c.id::text ILIKE ${pattern} OR u.username ILIKE ${pattern})`
      : Prisma.empty}`;
    const [rows, count] = await this.prisma.$transaction([
      this.prisma.$queryRaw<AdminConversation[]>`
        SELECT c.id::text, c.title, c.status, c.is_archived AS "isArchived", c.pinned_date AS "pinnedDate",
          c.created_at AS "createdAt", c.updated_at AS "updatedAt", u.id::text AS "ownerId", u.username, u.role
        FROM conversations c JOIN users u ON u.id::text = c.user_id WHERE ${where}
        ORDER BY c.updated_at DESC, c.id DESC LIMIT ${query.limit} OFFSET ${offset}
      `,
      this.prisma.$queryRaw<Array<{ total: bigint }>>`
        SELECT count(*) AS total FROM conversations c JOIN users u ON u.id::text = c.user_id WHERE ${where}
      `,
    ]);
    return {
      data: rows.map(({ ownerId, username, role, ...conversation }) => ({
        ...conversation, owner: { id: ownerId, username, role },
      })),
      total: Number(count[0].total),
    };
  }

  async transfer(id: string, input: TransferConversationDto, actorId: string) {
    id = id.toLowerCase();
    input = { expectedOwnerId: input.expectedOwnerId.toLowerCase(), targetUserId: input.targetUserId.toLowerCase() };
    const result = await this.prisma.$transaction(async (tx) => {
      // All transfers lock the conversation first, then users in the same order.
      const rows = await tx.$queryRaw<Array<{ userId: string; title: string | null; status: string; isDeleted: boolean }>>`
        SELECT user_id AS "userId", title, status, is_deleted AS "isDeleted"
        FROM conversations WHERE id = CAST(${id} AS uuid) FOR UPDATE
      `;
      const chat = rows[0];
      const userIds = [...new Set([actorId, input.targetUserId, ...(chat ? [chat.userId] : [])])];
      const users = await tx.$queryRaw<Array<{ id: string; role: string }>>`
        SELECT id::text, role FROM users WHERE id::text = ANY(${userIds}::text[]) ORDER BY id FOR UPDATE
      `;
      if (!users.some(user => user.id === actorId && 'SUPERUSER' === user.role)) throw new ForbiddenException();
      if (!chat || chat.isDeleted) throw new NotFoundException('Чат не найден');
      if (chat.userId !== input.expectedOwnerId) throw new ConflictException('Владелец чата изменился. Обновите список');
      if (!users.some(user => user.id === input.targetUserId)) throw new NotFoundException('Получатель не найден');
      if (chat.userId === input.targetUserId) throw new ConflictException('Чат уже принадлежит выбранному пользователю');
      if ('completed' !== chat.status) throw new ConflictException('Можно передавать только завершённые чаты');
      const [busy] = await tx.$queryRaw<Array<{ active: boolean }>>`
        SELECT EXISTS(SELECT 1 FROM benchmark_creator_jobs WHERE interview_session_id = ${id} AND status IN ('accepted', 'running'))
          OR EXISTS(SELECT 1 FROM benchmark_producer_jobs WHERE interview_session_id = ${id} AND status IN ('accepted', 'running'))
          OR EXISTS(SELECT 1 FROM recommendation_requests WHERE conversation_id = CAST(${id} AS uuid) AND status = 'pending')
          OR EXISTS(SELECT 1 FROM hypothesis_generations WHERE conversation_id = CAST(${id} AS uuid) AND status = 'pending')
          OR COALESCE((SELECT options->'responseState'->>'status' = 'pending' FROM messages
            WHERE conversation_id = CAST(${id} AS uuid) AND role = 'user' ORDER BY created_at DESC, id DESC LIMIT 1), false) AS active
      `;
      if (busy.active) throw new ConflictException('Дождитесь завершения всех операций чата');
      await tx.conversation.update({ where: { id }, data: { userId: input.targetUserId } });
      return { id, previousOwnerId: chat.userId, userId: input.targetUserId, title: chat.title };
    });
    this.conversations.ownershipTransferred(id);
    this.gateway.revokeConversationSubscribers(id);
    this.logger.log({ event: 'conversation.owner.transferred', actorId, conversationId: id,
      previousOwnerId: result.previousOwnerId, userId: result.userId });
    return result;
  }
}
