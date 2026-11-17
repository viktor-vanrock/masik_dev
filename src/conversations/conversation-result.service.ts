import { Injectable } from '@nestjs/common';
import { parseBenchmarkTestSnapshotV1 } from '@/benchmark-service/contracts/benchmark-integration.v1';
import { BenchmarkCommandReceiptDto } from '@/benchmark-service/integration/benchmark-command-receipt.dto';
import { BenchmarkType, BenchmarkExampleType } from '@/catalog/benchmark-test/types';
import { CatalogEntryService } from '@/catalog/catalog-entry/catalog-entry.service';
import { SubmitCatalogEntryDto } from '@/catalog/catalog-entry/dto/submit-catalog-entry.dto';
import { DictionaryAggregateItemType, SettingsAggregateType } from '@/catalog/settings/dictionary.types';
import { SettingsAggregateService } from '@/catalog/settings/settings-aggregate.service';
import { Prisma } from '@/generated/prisma/client';
import { BenchmarkJobsService } from '@/generation/benchmark-jobs.service';
import { apiError, stableStringify } from '@/generation/job-contract';
import { PrismaService } from '@/prisma/prisma.service';
import { DEFAULT_BENCHMARK_NAME, normalizeBenchmarkName } from './conversation-specification';
import { improvementSource, ImprovementSource } from './improvement-source';

type ObjectValue = Record<string, unknown>;
type ResultRow = {
  intent: string | null;
  role: string;
  improvement_source: unknown;
  agent_context: unknown;
  creator_id: string | null;
  producer_creator_id: string | null;
  creator_status: string | null;
  producer_status: string | null;
  brief: unknown;
  producer_brief: unknown;
  schema_version: string;
  num_tasks: number | null;
  request_hash: string;
  examples: unknown;
};

const object = (value: unknown): ObjectValue | null =>
  value && 'object' === typeof value && !Array.isArray(value) ? value as ObjectValue : null;
const text = (value: unknown) => 'string' === typeof value ? value : null == value ? '' : JSON.stringify(value);
const normalized = (value: string) => value.trim().toLocaleLowerCase();

/** Publishes server-owned Producer output through the normal moderated submission path. */
@Injectable()
export class ConversationResultService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly catalog: CatalogEntryService,
    private readonly settings: SettingsAggregateService,
    private readonly jobs: BenchmarkJobsService
  ) {}

  async submit(id: string, userId: string): Promise<BenchmarkType | BenchmarkCommandReceiptDto> {
    const settings = await this.settings.getAll();
    const material = await this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<ResultRow[]>`
        SELECT c.intent, c.improvement_source, c.agent_context, u.role,
          i.id::text AS creator_id, i.status AS creator_status, i.schema_version,
          i.brief, i.num_tasks, i.request_hash,
          p.creator_job_id::text AS producer_creator_id, p.status AS producer_status,
          p.brief AS producer_brief, p.result->'examples' AS examples
        FROM conversations c JOIN users u ON u.id::text = c.user_id
        LEFT JOIN benchmark_creator_jobs i ON i.interview_session_id = c.id::text
        LEFT JOIN benchmark_producer_jobs p ON p.interview_session_id = c.id::text
        WHERE c.id::text = ${id} AND c.user_id = ${userId} AND c.is_deleted = false
        FOR UPDATE OF c, u
      `;
      const row = rows[0];
      if (!row) throw apiError(404, 'conversation_not_found', 'Conversation not found');
      if ('DEMO' === row.role) throw apiError(403, 'demo_execution_forbidden', 'DEMO requests are saved without generating results');
      const existing = await tx.catalogEntry.findUnique({ where: { sourceConversationId: id }, select: { testId: true, authorId: true } });
      if (existing) {
        if (existing.authorId !== userId) throw apiError(404, 'conversation_not_found', 'Conversation not found');
        return { existing: existing.testId };
      }
      if (row.intent !== 'create_new' || row.creator_status !== 'succeeded' || row.producer_status !== 'succeeded'
        || !row.creator_id || row.creator_id !== row.producer_creator_id
        || !Array.isArray(row.examples) || 0 === row.examples.length
        || stableStringify(row.brief) !== stableStringify(row.producer_brief)) {
        throw apiError(409, 'production_result_required', 'The current Producer generation must finish before saving its result');
      }
      const source = improvementSource(row.improvement_source);
      if (!source) throw apiError(409, 'mapping_required', 'A parent Benchmark suite must be selected before saving this result');
      const confirmation = this.confirmation(id, row, source);
      const dto = await this.submission(id, row, source, confirmation, settings, tx);
      // Freeze together with the CatalogEntry and its outbox command. A local
      // validation/storage failure rolls everything back, leaving the interview
      // editable; concurrent publishes wait on this conversation's lock.
      await tx.conversation.update({ where: { id }, data: { status: 'completed' } });
      return { result: await this.catalog.submit(dto, userId, tx) };
    });
    if (material.existing !== undefined) return this.existingResult(material.existing, userId);
    return material.result;
  }

  private async existingResult(testId: string, userId: string): Promise<BenchmarkType | BenchmarkCommandReceiptDto> {
    try {
      return await this.catalog.findOwnById(testId, userId);
    } catch (error) {
      const command = await this.prisma.outboxMessage.findFirst({
        where: { aggregateId: testId, eventType: 'benchmark.test.create.requested.v1' },
        orderBy: { createdAt: 'desc' }, select: { id: true },
      });
      if (!command) throw error;
      return { operationId: command.id, aggregateId: testId, aggregateType: 'test', status: 'queued', statusUrl: `/api/benchmark-operations/${command.id}` };
    }
  }

  private confirmation(id: string, row: ResultRow, source: ImprovementSource): ObjectValue {
    this.jobs.assertImprovementMaterial(id, source, row.agent_context, {
      schema_version: row.schema_version, brief: row.brief as ObjectValue,
      num_tasks: row.num_tasks, request_hash: row.request_hash,
    });
    const context = object(row.agent_context);
    const modification = object(context?.modification);
    return object(modification?.confirmation)!;
  }

  private async submission(
    id: string, row: ResultRow, source: ImprovementSource, confirmation: ObjectValue,
    settings: SettingsAggregateType, tx: Prisma.TransactionClient
  ): Promise<SubmitCatalogEntryDto> {
    let original;
    try { original = parseBenchmarkTestSnapshotV1(source.taskProperties).specification; }
    catch { throw apiError(409, 'mapping_required', 'The source Test has no complete specification'); }
    const suite = await tx.catalogBenchmarkProjection.findFirst({ where: {
      benchmarkId: original.suiteId, deletedAt: null, name: { not: null }, nameEn: { not: null }, sourceCreatedAt: { not: null },
    }, select: { benchmarkId: true } });
    if (!suite) throw apiError(409, 'parent_benchmark_unavailable', 'Исходный бенчмарк удалён или недоступен; сохранить новую версию в нём нельзя');
    const requirements = confirmation.requirements as Record<string, string>;
    const brief = row.brief as ObjectValue;
    const test = object(brief.test)!;
    const unchanged = (key: keyof ImprovementSource['specification']) => requirements[key] === source.specification[key];
    const match = (value: string, items: DictionaryAggregateItemType[], field: string) => {
      const matches = items.filter((item) => [item.name, item.nameEn].some((label) => normalized(label) === normalized(value)));
      if (matches.length !== 1) throw apiError(409, 'mapping_required', `Не удалось однозначно сопоставить «${value}» со справочником «${field}». Требуется настройка сопоставления.`);
      return matches[0].id;
    };
    const languageId = unchanged('language') ? original.languageId : match(requirements.language, settings.parameters.languages, 'Язык');
    const difficultyId = unchanged('difficulty') ? original.difficultyId : match(requirements.difficulty, settings.parameters.difficulties, 'Сложность');
    const domainIds = unchanged('scope') ? [...original.domainIds]
      : requirements.scope.split(',').map((name) => match(name, settings.domains.domains, 'Область'));
    const taskTypeId = unchanged('output_format') ? original.taskTypeId
      : match(text(test.output_format), settings.parameters.taskTypes, 'Тип задания');
    const modalityIds = unchanged('input_format') && unchanged('output_format') ? [...original.modalityIds]
      : [...new Set([...this.strings(object(test.input)?.modalities), ...this.strings(object(test.output)?.modalities)])]
        .map((value) => match(value, settings.parameters.modalities, 'Модальность'));
    const metrics = await tx.metricDefinition.findMany({
      where: unchanged('evaluation') ? { id: { in: [...original.metricIds] } } : {
        OR: requirements.evaluation.split(',').map((name) => ({ name: { equals: name.trim(), mode: 'insensitive' as const } })),
      }, select: { id: true, name: true },
    });
    if (unchanged('evaluation') ? metrics.length !== original.metricIds.length
      : metrics.length !== requirements.evaluation.split(',').length) {
      throw apiError(409, 'mapping_required', 'Не удалось сопоставить согласованную оценку с метриками каталога');
    }
    const examples = (row.examples as unknown[]).map((example) => this.example(example));
    const inputs = examples.map(({ input }) => input.trim().split(/\s+/u).length);
    const outputs = examples.map(({ output }) => output.trim() ? output.trim().split(/\s+/u).length : 0);
    const distribution = (values: number[]) => { const sorted = [...values].sort((a, b) => a - b); return {
      min: sorted[0], median: sorted[Math.floor(sorted.length / 2)], max: sorted[sorted.length - 1],
    }; };
    const name = normalizeBenchmarkName(confirmation.benchmark_name) ?? DEFAULT_BENCHMARK_NAME;
    if (name.length > 500) throw apiError(409, 'mapping_required', 'The benchmark name exceeds 500 characters');
    if (normalized(name) === normalized(source.name)) {
      throw apiError(409, 'result_name_required', 'Назовите новую версию иначе, чем исходный тест, и подтвердите требования заново');
    }
    const duplicate = await tx.catalogTestProjection.findFirst({ where: {
      benchmarkId: original.suiteId, deletedAt: null,
      OR: [{ name: { equals: name, mode: 'insensitive' } }, { nameEn: { equals: name, mode: 'insensitive' } }],
    }, select: { testId: true } });
    if (duplicate) throw apiError(409, 'result_name_required', 'Тест с таким именем уже есть в исходном бенчмарке; выберите другое имя');
    return {
      sourceConversationId: id, suiteId: original.suiteId, name,
      nameEn: name,
      description: requirements.goal, taskDescription: requirements.goal,
      instructions: [requirements.goal, `Область: ${requirements.scope}`,
        `Вход: ${requirements.input_format}`, `Ответ: ${requirements.output_format}`,
        `Язык: ${requirements.language}`, `Сложность: ${requirements.difficulty}`,
        `Оценка: ${requirements.evaluation}`].join('\n'),
      macroGroupId: original.macroGroupId, subGroupIds: [...original.subGroupIds], abilityTaxonIds: [...original.abilityTaxonIds],
      taskTypeId, languageId, difficultyId, domainIds, modalityIds,
      subdomainIds: unchanged('scope') ? [...original.subdomainIds] : [],
      capabilityIds: [...original.capabilityIds], skills: [...original.skills], abilityTags: [...original.abilityTags],
      metrics: metrics.map(({ name: metricName }) => metricName), examples,
      references: source.references, links: [], codebase: null, datasetSubsamples: [],
      contextFieldFormat: requirements.input_format, answerFieldFormat: requirements.output_format,
      evaluationLogic: requirements.evaluation, knowledgeLevel: text(object(brief.taxonomy)?.knowledge_level),
      sizeInSamples: examples.length, medianSampleSizeWords: distribution(inputs).median,
      requestLengthDist: distribution(inputs), responseLengthDist: distribution(outputs), isGenerated: true,
    };
  }

  private strings(value: unknown): string[] { return Array.isArray(value) ? value.filter((item): item is string => 'string' === typeof item) : []; }

  private example(value: unknown): BenchmarkExampleType {
    const example = object(value);
    const task = object(example?.task) ?? example;
    if (!example || !task) throw apiError(409, 'invalid_production_result', 'Produced tasks must be objects');
    const choices = task.options ?? task.choices;
    const options = Array.isArray(choices) ? choices.map((choice, index) => `${String.fromCharCode(65 + index)}. ${text(choice)}`).join('\n')
      : object(choices) ? Object.entries(choices as ObjectValue).map(([key, option]) => `${key}. ${text(option)}`).join('\n') : text(choices);
    const input = example.input ?? task.question ?? task.input ?? example.question;
    const output = example.output ?? task.correct_answer ?? task.ground_truth ?? task.output ?? task.answer;
    if (null == input || null == output || !text(input).trim()) throw apiError(409, 'invalid_production_result', 'Produced tasks require an input and a reference answer');
    const explanation = task.solution ?? task.explanation;
    return { input: `${text(input)}${options ? `\n${options}` : ''}`, output: text(output), ...(null == explanation ? {} : { explanation: text(explanation) }) };
  }
}
