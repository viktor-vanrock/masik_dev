import { createHash, randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException, PayloadTooLargeException } from '@nestjs/common';
import { isUUID } from 'class-validator';
import { Prisma } from '@/generated/prisma/client';
import { stableStringify } from '@/generation/job-contract';
import { PrismaService } from '@/prisma/prisma.service';
import { DemoChatInterviewStateDto, DemoChatOptionDto, ImportDemoConversationDto, ImportedDemoConversationDto } from './dto/import-demo-conversation.dto';

const specificationFields = {
  goal: 'goal', domain: 'scope', language: 'language', metric: 'evaluation',
  taskFormat: 'output_format', inputFormat: 'input_format', difficulty: 'difficulty',
} as const;

export function demoRequirements(specification: DemoChatInterviewStateDto): Record<string, string> {
  return Object.fromEntries(Object.entries(specificationFields).flatMap(([key, field]) => {
    const value = specification[key as keyof typeof specificationFields];
    return 'string' === typeof value ? [[field, value.trim()]] : [];
  }));
}

@Injectable()
export class DemoConversationImportService {
  private readonly logger = new Logger(DemoConversationImportService.name);

  constructor(private readonly prisma: PrismaService) {}

  async import(input: ImportDemoConversationDto, actorId: string, key: string): Promise<ImportedDemoConversationDto> {
    if (!isUUID(key, '4')) throw new BadRequestException('Idempotency-Key must be a UUID v4');
    const payload: ImportDemoConversationDto = JSON.parse(JSON.stringify({ ...input, targetUserId: input.targetUserId.toLowerCase() }));
    const serialized = stableStringify(payload);
    if (Buffer.byteLength(serialized, 'utf8') > 32 * 1024 * 1024) throw new PayloadTooLargeException('Demo chat import exceeds 32 MiB');
    this.validateHistory(payload);
    const requestHash = createHash('sha256').update(serialized).digest('hex');
    const result = await this.prisma.$transaction(async tx => {
      // Lock the actor too: concurrent retries of the same import cannot both create a chat.
      const users = await tx.$queryRaw<Array<{ id: string; role: string }>>`
        SELECT id::text, role FROM users WHERE id::text = ANY(${[actorId, payload.targetUserId]}::text[]) ORDER BY id FOR UPDATE
      `;
      if (!users.some(user => user.id === actorId && 'SUPERUSER' === user.role)) throw new ForbiddenException();
      const existing = await tx.demoConversationImport.findUnique({
        where: { actorId_idempotencyKey: { actorId, idempotencyKey: key.toLowerCase() } },
        include: { conversation: true },
      });
      if (existing) {
        if (existing.requestHash !== requestHash) throw new ConflictException('Idempotency-Key was already used for another import');
        const context = existing.conversation.agentContext as Record<string, unknown> | null;
        const origin = context?.demo_import as Record<string, unknown> | undefined;
        if (existing.conversation.isDeleted || existing.conversation.userId !== payload.targetUserId || origin?.editedAt) {
          throw new ConflictException('The imported chat has been deleted or transferred; it will not be recreated');
        }
        return this.response(existing.conversation.id, payload, existing.inventorJobId, existing.producerJobId);
      }
      const target = users.find(user => user.id === payload.targetUserId);
      if (!target) throw new NotFoundException('Target user not found');
      if (target.role !== 'DEMO' && target.id !== actorId) throw new BadRequestException('Target must be DEMO or the current SUPERUSER');
      const id = randomUUID(), inventorJobId = randomUUID(), producerJobId = randomUUID();
      const now = new Date();
      const spec = { ...demoRequirements(payload.specification), task_count: String(payload.inventorExamples.length) };
      const origin = { kind: 'demo_import', actorId, importedAt: now.toISOString() };
      const brief = JSON.stringify({ ...origin, specification: payload.specification });
      const inventor = JSON.stringify({ status: 'succeeded', source: 'demo_import', examples: payload.inventorExamples });
      const producer = JSON.stringify({ status: 'succeeded', source: 'demo_import', examples: payload.productionExamples });
      await tx.conversation.create({ data: {
        id, userId: target.id, title: payload.title.trim(), status: 'completed', intent: 'create_new',
        pinnedDate: payload.isPinned ? now : null,
        agentContext: { requirements: spec, benchmark_name: payload.specification.name.trim(),
          creation_requested: true, demo_import: origin },
        messages: { create: payload.messages.map((message, index) => ({
          role: message.role, kind: message.kind, content: message.content,
          createdAt: new Date(now.getTime() - payload.messages.length + index),
          optionId: 'question' === message.kind ? message.questionKey : message.optionId,
          ...(message.interviewState ? { interviewState: demoRequirements(message.interviewState) } : {}),
          ...('result' === message.kind ? { options: { status: 'done', generationJobId: inventorJobId,
            ...(message.presentation ? { demoPresentation: { ...message.presentation } } : {}) } }
            : message.options ? { options: message.options as unknown as Prisma.InputJsonArray }
              : message.presentation ? { options: { demoPresentation: { ...message.presentation } } } : {}),
        })) },
      } });
      // Insert terminal snapshots directly. Neither worker queue receives an accepted/running job.
      await tx.$executeRaw`
        INSERT INTO benchmark_creator_jobs(id, interview_session_id, schema_version, brief, request_hash, status, result, result_hash, num_tasks, progress)
        VALUES(CAST(${inventorJobId} AS uuid), ${id}, 'demo-import-v1', CAST(${brief} AS jsonb), ${requestHash}, 'succeeded',
          CAST(${inventor} AS jsonb), ${createHash('sha256').update(inventor).digest('hex')}, ${payload.inventorExamples.length}, '{"phase":"finished"}'::jsonb)
      `;
      await tx.$executeRaw`
        INSERT INTO benchmark_producer_jobs(id, interview_session_id, creator_job_id, brief, seed_examples, requested_count, selected_indices, status, result, result_hash, progress)
        VALUES(CAST(${producerJobId} AS uuid), ${id}, CAST(${inventorJobId} AS uuid), CAST(${brief} AS jsonb),
          CAST(${JSON.stringify(payload.inventorExamples)} AS jsonb), ${payload.productionRequestedCount ?? payload.productionExamples.length},
          CAST(${JSON.stringify(payload.inventorExamples.map((_, index) => index))} AS jsonb), 'succeeded', CAST(${producer} AS jsonb),
          ${createHash('sha256').update(producer).digest('hex')}, '{"phase":"finished"}'::jsonb)
      `;
      await tx.demoConversationImport.create({ data: {
        actorId, idempotencyKey: key.toLowerCase(), requestHash, conversationId: id, inventorJobId, producerJobId,
      } });
      return this.response(id, payload, inventorJobId, producerJobId);
    }, { timeout: 15000 });
    this.logger.log({ event: 'demo_chat.imported', actorId, targetUserId: result.userId, conversationId: result.id });
    return result;
  }

  private response(id: string, input: ImportDemoConversationDto, inventorJobId: string,
    producerJobId: string): ImportedDemoConversationDto {
    return { id, userId: input.targetUserId, title: input.title.trim(), status: 'completed', messageCount: input.messages.length,
      inventorJobId, producerJobId, path: `/create?session=${id}` };
  }

  validateHistory(input: Pick<ImportDemoConversationDto, 'messages' | 'inventorExamples' | 'productionExamples' | 'productionRequestedCount'>): void {
    if ((input.productionRequestedCount ?? input.productionExamples.length) < input.productionExamples.length) {
      throw new BadRequestException('Requested Producer count cannot be less than imported examples');
    }
    const last = input.messages.at(-1);
    if (last?.role !== 'agent' || last.kind !== 'result' || !input.messages.some(message => 'user' === message.role)) {
      throw new BadRequestException('History must contain a user message and end with an agent result');
    }
    let options: DemoChatOptionDto[] = [];
    for (const message of input.messages) {
      const allowed = 'user' === message.role ? ['text', 'option'] : ['text', 'question', 'result'];
      if (!allowed.includes(message.kind)) throw new BadRequestException('Message kind does not match its role');
      if (message.presentation) {
        if ('agent' !== message.role || !['text', 'result'].includes(message.kind)) {
          throw new BadRequestException('Presentation components belong only to agent text/result messages');
        }
        if ('generation_progress' !== message.presentation.type && message.presentation.status !== undefined) {
          throw new BadRequestException('Presentation status belongs only to generation_progress');
        }
      }
      if ('question' === message.kind) {
        options = message.options ?? [];
        if (new Set(options.map(option => option.id)).size !== options.length) throw new BadRequestException('Question option IDs must be unique');
      } else if (message.options != null || message.questionKey != null || message.interviewState != null) {
        throw new BadRequestException('options, questionKey and interviewState belong only to agent questions');
      }
      if ('option' === message.kind) {
        if (!options.some(option => option.id === message.optionId && option.label === message.content)) {
          throw new BadRequestException('User option must match the latest question choice ID and label');
        }
        options = [];
      } else if (message.optionId != null) throw new BadRequestException('optionId belongs only to user options');
      if ('user' === message.role || 'result' === message.kind) options = [];
    }
    for (const example of [...input.inventorExamples, ...input.productionExamples]) {
      if (!example.input.trim()) throw new BadRequestException('Example input must contain non-whitespace text');
    }
  }
}
