import { Readable } from 'node:stream';
import { BadRequestException, Injectable, Logger, NotFoundException, StreamableFile } from '@nestjs/common';
import { ConversationStatus, Prisma } from '@/generated/prisma/client';
import { PrismaService } from '@/prisma/prisma.service';
import { ListAdminConversationsDto } from './dto/adminConversations.dto';

type InterviewSummary = {
  id: string;
  title: string | null;
  status: ConversationStatus;
  createdAt: Date;
  updatedAt: Date;
  owner: { id: string; username: string; role: string };
  hasBrief: boolean;
  briefStatus: 'collected' | 'ready' | null;
  importedDemo: boolean;
};

type InterviewRow = InterviewSummary & {
  requirements: Prisma.JsonValue | null;
  brief: Prisma.JsonObject | null;
  briefSource: 'prepared' | 'creator_job' | null;
};

const interviews = Prisma.sql`
  FROM conversations c
  JOIN users u ON u.id::text = c.user_id
  LEFT JOIN benchmark_creator_jobs j ON j.interview_session_id = c.id::text
  CROSS JOIN LATERAL (
    SELECT CASE
        WHEN c.agent_context->'prepared_brief'->>'status' IN ('collected', 'ready')
          AND c.agent_context->'prepared_brief'->'requirements' = c.agent_context->'requirements'
          AND jsonb_typeof(c.agent_context->'prepared_brief'->'brief') = 'object'
          AND c.agent_context->'prepared_brief'->'brief' <> '{}'::jsonb
        THEN c.agent_context->'prepared_brief'
      END AS prepared,
      CASE WHEN j.schema_version <> 'demo-import-v1' AND jsonb_typeof(j.brief) = 'object' AND j.brief <> '{}'::jsonb
        THEN j.brief
      END AS generated
  ) saved
  WHERE c.is_deleted = false AND (
    saved.prepared IS NOT NULL OR saved.generated IS NOT NULL
    OR (jsonb_typeof(c.agent_context->'requirements') = 'object' AND c.agent_context->'requirements' <> '{}'::jsonb)
    OR (
      (c.intent = 'create_new' OR c.improvement_source IS NOT NULL OR c.agent_context->>'creation_requested' = 'true')
      AND EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = c.id AND m.role = 'user')
    )
  )
`;

const summary = Prisma.sql`
  c.id::text, c.title, c.status::text, c.created_at AS "createdAt", c.updated_at AS "updatedAt",
  jsonb_build_object('id', u.id, 'username', u.username, 'role', u.role) AS owner,
  (saved.prepared IS NOT NULL OR saved.generated IS NOT NULL) AS "hasBrief",
  CASE WHEN saved.prepared IS NOT NULL THEN saved.prepared->>'status'
    WHEN saved.generated IS NOT NULL THEN 'ready'
  END AS "briefStatus",
  COALESCE(c.agent_context->'demo_import'->>'kind' = 'demo_import', false) AS "importedDemo"
`;

const detail = Prisma.sql`
  ${summary}, c.agent_context->'requirements' AS requirements, COALESCE(saved.prepared->'brief', saved.generated) AS brief,
  CASE WHEN saved.prepared IS NOT NULL THEN 'prepared' WHEN saved.generated IS NOT NULL THEN 'creator_job' END AS "briefSource"
`;

function matchSearch(search?: string): Prisma.Sql {
  const value = search?.trim();
  if (!value) return Prisma.empty;
  const pattern = `%${value.replace(/[\\%_]/g, '\\$&')}%`;
  return Prisma.sql`AND (c.title ILIKE ${pattern} OR c.id::text ILIKE ${pattern} OR u.username ILIKE ${pattern})`;
}

@Injectable()
export class AdminInterviewsService {
  private readonly logger = new Logger(AdminInterviewsService.name);

  constructor(private readonly prisma: PrismaService) {}

  async list({ page, limit, search }: ListAdminConversationsDto) {
    const offset = (page - 1) * limit;
    if (!Number.isSafeInteger(offset)) throw new BadRequestException('Invalid page');
    const where = matchSearch(search);
    const [data, [count]] = await this.prisma.$transaction([
      this.prisma.$queryRaw<InterviewSummary[]>`SELECT ${summary} ${interviews} ${where}
        ORDER BY c.updated_at DESC, c.id DESC LIMIT ${limit} OFFSET ${offset}`,
      this.prisma.$queryRaw<Array<{ total: bigint }>>`SELECT count(*) AS total ${interviews} ${where}`,
    ], { isolationLevel: 'RepeatableRead' });
    return { data, total: Number(count.total) };
  }

  async findById(id: string) {
    return this.prisma.$transaction(async tx => {
      const [row] = await tx.$queryRaw<InterviewRow[]>`SELECT ${detail} ${interviews} AND c.id = ${id}::uuid`;
      if (!row) throw new NotFoundException('Интервью не найдено');
      const [document] = await this.withMessages(tx, [row]);
      return document;
    }, { isolationLevel: 'RepeatableRead' });
  }

  export(search: string | undefined, actorId: string): StreamableFile {
    this.logger.log({ event: 'interviews.export.requested', actorId });
    return new StreamableFile(Readable.from(this.exportJson(search)), {
      type: 'application/json; charset=utf-8',
      disposition: 'attachment; filename="interviews-and-briefs.json"',
    });
  }

  private async *exportJson(search?: string): AsyncGenerator<string> {
    const where = matchSearch(search);
    let cursor: string | null = null;
    while (true) {
      const rows = await this.prisma.$transaction(async tx => {
        const after = cursor ? Prisma.sql`AND c.id > ${cursor}::uuid` : Prisma.empty;
        const batch = await tx.$queryRaw<InterviewRow[]>`SELECT ${detail} ${interviews} ${where} ${after} ORDER BY c.id LIMIT 20`;
        return this.withMessages(tx, batch);
      }, { isolationLevel: 'RepeatableRead' });
      if (!rows.length) break;
      for (const row of rows) {
        yield `${cursor ? ',\n' : '[\n'}${JSON.stringify(row)}`;
        cursor = row.id;
      }
    }
    yield cursor ? '\n]' : '[]';
  }

  private async withMessages(tx: Prisma.TransactionClient, rows: InterviewRow[]) {
    if (!rows.length) return [];
    const messages = await tx.message.findMany({
      where: { conversationId: { in: rows.map(({ id }) => id) } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { conversationId: true, id: true, role: true, kind: true, content: true, createdAt: true,
        optionId: true, options: true, interviewState: true },
    });
    const byInterview = new Map<string, typeof messages>();
    for (const message of messages) {
      const group = byInterview.get(message.conversationId);
      if (group) group.push(message);
      else byInterview.set(message.conversationId, [message]);
    }
    return rows.map(({ requirements, ...row }) => ({
      ...row,
      requirements: Object.fromEntries(Object.entries(
        requirements && 'object' === typeof requirements && !Array.isArray(requirements) ? requirements : {})
        .filter((entry): entry is [string, string] => 'string' === typeof entry[1] && Boolean(entry[1].trim()))),
      messages: (byInterview.get(row.id) ?? []).map(({ conversationId, options, ...message }) => {
        void conversationId;
        return { ...message, ...(Array.isArray(options) ? { options } : {}) };
      }),
    }));
  }
}
