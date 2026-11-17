import { createHash, randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException, PayloadTooLargeException } from '@nestjs/common';
import { BenchmarkExampleDto } from '@/catalog/benchmark-test/dto/createBenchmarkTest.dto';
import { Message, Prisma } from '@/generated/prisma/client';
import { stableStringify } from '@/generation/job-contract';
import { PrismaService } from '@/prisma/prisma.service';
import { ConversationsGateway } from './conversations.gateway';
import { ConversationsService } from './conversations.service';
import { DemoConversationImportService, demoRequirements } from './demo-conversation-import.service';
import { EditDemoConversationDto, EditableDemoChatMessageDto } from './dto/edit-demo-conversation.dto';
import { DemoChatSpecificationDto } from './dto/import-demo-conversation.dto';

const object = (value: unknown): Record<string, unknown> =>
  value && 'object' === typeof value && !Array.isArray(value) ? value as Record<string, unknown> : {};
const text = (value: unknown): string => 'string' === typeof value ? value : null == value ? '' : JSON.stringify(value);
const hash = (value: string) => createHash('sha256').update(value).digest('hex');

/** A lossless public question/answer view; untouched snapshots retain all original ML metadata. */
export function editableDemoExamples(result: unknown): BenchmarkExampleDto[] {
  const examples = object(result).examples;
  if (!Array.isArray(examples)) return [];
  return examples.map((value) => {
    const example = object(value), task = object(example.task);
    let input = text(example.input ?? task.question ?? task.input ?? example.question);
    const choices = task.options ?? task.choices ?? example.options ?? example.choices;
    const entries = Array.isArray(choices) ? choices.map((choice, index) => [String.fromCharCode(65 + index), text(choice)])
      : Object.entries(object(choices)).map(([key, choice]) => [key, text(choice)]);
    const missing = entries.filter(([key, label]) => !input.split(/\r?\n/).some(line =>
      line.trim() === `${key}. ${label}` || line.trim() === `${key}) ${label}`));
    if (missing.length) input += `\n${missing.map(([key, label]) => `${key}. ${label}`).join('\n')}`;
    let answer = example.output ?? task.correct_answer ?? task.ground_truth ?? task.output ?? task.answer;
    if (null == answer && Number.isInteger(task.correct_index)) answer = entries[Number(task.correct_index)]?.[0];
    const explanation = example.explanation ?? task.explanation ?? task.solution;
    return { input, output: text(answer), ...(null == explanation ? {} : { explanation: text(explanation) }) };
  });
}

type LockedChat = {
  id: string; userId: string; title: string | null; status: string; isDeleted: boolean;
  pinnedDate: Date | null; updatedAt: string; agentContext: Prisma.JsonValue | null;
};
type ResultRow = {
  id: string; result: Prisma.JsonValue | null; requestedCount?: number;
  seedExamples?: Prisma.JsonValue; selectedIndices?: Prisma.JsonValue;
};

@Injectable()
export class DemoConversationEditorService {
  private readonly logger = new Logger(DemoConversationEditorService.name);
  constructor(private readonly prisma: PrismaService, private readonly imports: DemoConversationImportService,
    private readonly conversations: ConversationsService, private readonly gateway: ConversationsGateway) {}

  async get(id: string, actorId: string) {
    return this.prisma.$transaction(async tx => {
      const { chat, owner } = await this.lock(tx, id.toLowerCase(), actorId);
      return this.document(tx, chat, owner);
    });
  }

  async save(id: string, input: EditDemoConversationDto, actorId: string) {
    id = id.toLowerCase();
    input = JSON.parse(JSON.stringify(input)) as EditDemoConversationDto;
    if (Buffer.byteLength(stableStringify(input), 'utf8') > 32 * 1024 * 1024) throw new PayloadTooLargeException('Demo chat exceeds 32 MiB');
    // Recommendation events preserve their existing metadata and are checked separately below.
    this.imports.validateHistory({ ...input, messages: input.messages.map(message => ({ ...message,
      kind: 'recommendation_selected' === message.kind || 'recommendation_rejected' === message.kind ? 'text' : message.kind })) });
    const result = await this.prisma.$transaction(async tx => {
      const { chat, owner } = await this.lock(tx, id, actorId);
      if (chat.userId !== input.expectedOwnerId.toLowerCase()) throw new ConflictException('Владелец чата изменился. Откройте чат заново');
      const [version] = await tx.$queryRaw<Array<{ matches: boolean }>>`
        SELECT updated_at = CAST(${input.expectedUpdatedAt} AS timestamptz) AS matches FROM conversations WHERE id = CAST(${id} AS uuid)
      `;
      if (!version.matches) throw new ConflictException('Чат был изменён. Откройте его заново, чтобы не потерять правки');
      const oldMessages = await tx.message.findMany({ where: { conversationId: id } });
      const messages = new Map(oldMessages.map(message => [message.id, message]));
      const seen = new Set<string>();
      for (const message of input.messages) {
        if (message.id && (!messages.has(message.id.toLowerCase()) || seen.has(message.id.toLowerCase()))) {
          throw new BadRequestException('Message IDs must be unique and belong to this chat');
        }
        if (message.id) { message.id = message.id.toLowerCase(); seen.add(message.id); }
        if (message.kind.startsWith('recommendation_')) {
          if (message.presentation) throw new BadRequestException('Recommendation events cannot contain presentation components');
          if ('user' !== message.role || !message.id || messages.get(message.id)?.kind !== message.kind) {
            throw new BadRequestException('Recommendation events can only preserve existing user messages');
          }
          if (messages.get(message.id)?.content !== message.content) {
            throw new BadRequestException('Recommendation service events contain stable Test references and cannot be edited as text');
          }
        }
      }
      const now = new Date();
      const origin = { ...object(object(chat.agentContext).demo_import), kind: 'demo_import', actorId,
        editedAt: now.toISOString(), source: 'demo_constructor' };
      const brief = JSON.stringify({ ...origin, specification: input.specification });
      const inventorJobId = await this.snapshots(tx, id, input, brief);
      await tx.message.deleteMany({ where: { conversationId: id, id: { notIn: [...seen] } } });
      for (const [index, message] of input.messages.entries()) {
        const previous = message.id ? messages.get(message.id) : undefined;
        const data = this.messageData(message, previous, inventorJobId,
          new Date(now.getTime() - input.messages.length + index));
        if (message.id) await tx.message.update({ where: { id: message.id }, data });
        else await tx.message.create({ data: { ...data, conversationId: id } });
      }
      await tx.conversation.update({ where: { id }, data: {
        title: input.title.trim(),
        pinnedDate: input.isPinned === undefined ? chat.pinnedDate : input.isPinned ? chat.pinnedDate ?? now : null,
        agentContext: { requirements: { ...demoRequirements(input.specification), task_count: String(input.inventorExamples.length) },
          benchmark_name: input.specification.name.trim(), creation_requested: true, demo_import: origin },
        // Ensure the editor version changes even if two saves happen within one millisecond.
        updatedAt: new Date(Math.max(now.getTime(), new Date(chat.updatedAt).getTime() + 1)),
      } });
      const { chat: saved } = await this.lock(tx, id, actorId);
      return this.document(tx, saved, owner);
    }, { timeout: 20000 });
    this.conversations.ownershipTransferred(id);
    this.gateway.revokeConversationSubscribers(id);
    this.logger.log({ event: 'demo_chat.edited', actorId, conversationId: id, ownerId: result.userId });
    return result;
  }

  private async lock(tx: Prisma.TransactionClient, id: string, actorId: string) {
    const [chat] = await tx.$queryRaw<LockedChat[]>`
      SELECT id::text, user_id AS "userId", title, status, is_deleted AS "isDeleted", pinned_date AS "pinnedDate", agent_context AS "agentContext",
        to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "updatedAt"
      FROM conversations WHERE id = CAST(${id} AS uuid) FOR UPDATE
    `;
    const users = await tx.$queryRaw<Array<{ id: string; username: string; role: string }>>`
      SELECT id::text, username, role FROM users WHERE id::text = ANY(${[actorId, ...(chat ? [chat.userId] : [])]}::text[]) ORDER BY id FOR UPDATE
    `;
    if (!users.some(user => user.id === actorId && 'SUPERUSER' === user.role)) throw new ForbiddenException();
    if (!chat || chat.isDeleted) throw new NotFoundException('Чат не найден');
    if ('completed' !== chat.status) throw new ConflictException('Редактировать можно только завершённые чаты');
    const [busy] = await tx.$queryRaw<Array<{ active: boolean }>>`
      SELECT EXISTS(SELECT 1 FROM benchmark_creator_jobs WHERE interview_session_id = ${id} AND status IN ('accepted', 'running'))
        OR EXISTS(SELECT 1 FROM benchmark_producer_jobs WHERE interview_session_id = ${id} AND status IN ('accepted', 'running'))
        OR EXISTS(SELECT 1 FROM recommendation_requests WHERE conversation_id = CAST(${id} AS uuid) AND status = 'pending')
        OR EXISTS(SELECT 1 FROM hypothesis_generations WHERE conversation_id = CAST(${id} AS uuid) AND status = 'pending')
        OR COALESCE((SELECT options->'responseState'->>'status' = 'pending' FROM messages
          WHERE conversation_id = CAST(${id} AS uuid) AND role = 'user' ORDER BY created_at DESC, id DESC LIMIT 1), false) AS active
    `;
    if (busy.active) throw new ConflictException('Дождитесь завершения всех операций чата');
    const owner = users.find(user => user.id === chat.userId);
    if (!owner) throw new ConflictException('Владелец чата не найден');
    return { chat, owner };
  }

  private async document(tx: Prisma.TransactionClient, chat: LockedChat, owner: { id: string; username: string; role: string }) {
    const context = object(chat.agentContext), requirements = object(context.requirements);
    const specification: Partial<DemoChatSpecificationDto> = {};
    if ('string' === typeof context.benchmark_name) specification.name = context.benchmark_name;
    for (const [key, field] of Object.entries({ goal: 'goal', domain: 'scope', language: 'language', metric: 'evaluation',
      taskFormat: 'output_format', inputFormat: 'input_format', difficulty: 'difficulty' })) {
      if ('string' === typeof requirements[field]) specification[key] = requirements[field];
    }
    const messages = await tx.message.findMany({ where: { conversationId: chat.id }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
    const inventor = await tx.$queryRaw<ResultRow[]>`SELECT id::text, result FROM benchmark_creator_jobs WHERE interview_session_id = ${chat.id}`;
    const producer = await tx.$queryRaw<ResultRow[]>`SELECT id::text, result, requested_count AS "requestedCount" FROM benchmark_producer_jobs WHERE interview_session_id = ${chat.id}`;
    return { id: chat.id, userId: chat.userId, owner, updatedAt: chat.updatedAt, isPinned: chat.pinnedDate !== null,
      title: chat.title ?? '', specification, messages: messages.map(message => this.editableMessage(message)),
      inventorExamples: editableDemoExamples(inventor[0]?.result), productionExamples: editableDemoExamples(producer[0]?.result),
      productionRequestedCount: producer[0]?.requestedCount ?? null };
  }

  private editableMessage(message: Message): EditableDemoChatMessageDto {
    const interviewState = object(message.interviewState), state: Record<string, string> = {};
    for (const [key, field] of Object.entries({ goal: 'goal', domain: 'scope', language: 'language', metric: 'evaluation',
      taskFormat: 'output_format', inputFormat: 'input_format', difficulty: 'difficulty' })) {
      if ('string' === typeof interviewState[field]) state[key] = interviewState[field];
    }
    return { id: message.id, role: message.role, kind: message.kind, content: message.content,
      ...(object(message.options).demoPresentation ? { presentation: object(message.options).demoPresentation as EditableDemoChatMessageDto['presentation'] } : {}),
      ...('question' === message.kind ? {
        ...(Array.isArray(message.options) && message.options.length ? { options: message.options as unknown as EditableDemoChatMessageDto['options'] } : {}),
        ...(message.optionId ? { questionKey: message.optionId } : {}),
        ...(Object.keys(state).length ? { interviewState: state } : {}),
      } : 'option' === message.kind && message.optionId ? { optionId: message.optionId } : {}) };
  }

  private messageData(message: EditableDemoChatMessageDto, previous: Message | undefined, inventorJobId: string, createdAt: Date) {
    const metadata = { ...object('result' === message.kind || previous?.kind === message.kind ? previous?.options : null) };
    delete metadata.demoPresentation;
    if (message.presentation) metadata.demoPresentation = { ...message.presentation };
    return { role: message.role, kind: message.kind, content: message.content, createdAt,
      optionId: 'question' === message.kind ? message.questionKey ?? null : 'option' === message.kind ? message.optionId ?? null : previous?.kind === message.kind ? previous.optionId : null,
      interviewState: message.interviewState ? demoRequirements(message.interviewState) : Prisma.DbNull,
      options: 'question' === message.kind ? message.options as unknown as Prisma.InputJsonArray ?? Prisma.DbNull
        : 'result' === message.kind ? { ...metadata, status: 'done', generationJobId: inventorJobId } as Prisma.InputJsonObject
          : Object.keys(metadata).length ? metadata as Prisma.InputJsonObject : Prisma.DbNull };
  }

  private async snapshots(tx: Prisma.TransactionClient, id: string, input: EditDemoConversationDto, brief: string) {
    const [inventor] = await tx.$queryRaw<ResultRow[]>`SELECT id::text, result FROM benchmark_creator_jobs WHERE interview_session_id = ${id} FOR UPDATE`;
    const [producer] = await tx.$queryRaw<ResultRow[]>`
      SELECT id::text, result, seed_examples AS "seedExamples", selected_indices AS "selectedIndices"
      FROM benchmark_producer_jobs WHERE interview_session_id = ${id} FOR UPDATE
    `;
    const inventorJobId = inventor?.id ?? randomUUID(), producerJobId = producer?.id ?? randomUUID();
    const result = (previous: ResultRow | undefined, examples: BenchmarkExampleDto[]) => JSON.stringify(
      previous?.result && stableStringify(editableDemoExamples(previous.result)) === stableStringify(examples)
        ? previous.result : { status: 'succeeded', source: 'demo_import', examples });
    const inventorResult = result(inventor, input.inventorExamples), producerResult = result(producer, input.productionExamples);
    const sameSeeds = inventor && producer &&
      stableStringify(editableDemoExamples(inventor.result)) === stableStringify(input.inventorExamples);
    const seeds = sameSeeds ? producer.seedExamples : input.inventorExamples;
    const selected = sameSeeds ? producer.selectedIndices : input.inventorExamples.map((_, index) => index);
    await tx.$executeRaw`
      INSERT INTO benchmark_creator_jobs(id, interview_session_id, schema_version, brief, request_hash, status, result, result_hash, num_tasks, progress)
      VALUES(CAST(${inventorJobId} AS uuid), ${id}, 'demo-import-v1', CAST(${brief} AS jsonb), ${hash(brief)}, 'succeeded',
        CAST(${inventorResult} AS jsonb), ${hash(inventorResult)}, ${input.inventorExamples.length}, '{"phase":"finished"}'::jsonb)
      ON CONFLICT(interview_session_id) DO UPDATE SET schema_version = EXCLUDED.schema_version, brief = EXCLUDED.brief,
        request_hash = EXCLUDED.request_hash, status = 'succeeded', result = EXCLUDED.result, result_hash = EXCLUDED.result_hash,
        num_tasks = EXCLUDED.num_tasks, progress = EXCLUDED.progress, updated_at = now(), lease_token = NULL, lease_expires_at = NULL
    `;
    await tx.$executeRaw`
      INSERT INTO benchmark_producer_jobs(id, interview_session_id, creator_job_id, brief, seed_examples, requested_count, selected_indices, status, result, result_hash, progress)
      VALUES(CAST(${producerJobId} AS uuid), ${id}, CAST(${inventorJobId} AS uuid), CAST(${brief} AS jsonb), CAST(${JSON.stringify(seeds)} AS jsonb),
        ${input.productionRequestedCount ?? input.productionExamples.length}, CAST(${JSON.stringify(selected)} AS jsonb),
        'succeeded', CAST(${producerResult} AS jsonb), ${hash(producerResult)}, '{"phase":"finished"}'::jsonb)
      ON CONFLICT(interview_session_id) DO UPDATE SET creator_job_id = EXCLUDED.creator_job_id, brief = EXCLUDED.brief,
        seed_examples = EXCLUDED.seed_examples, requested_count = EXCLUDED.requested_count, selected_indices = EXCLUDED.selected_indices,
        status = 'succeeded', result = EXCLUDED.result, result_hash = EXCLUDED.result_hash, progress = EXCLUDED.progress,
        updated_at = now(), lease_token = NULL, lease_expires_at = NULL
    `;
    return inventorJobId;
  }
}
