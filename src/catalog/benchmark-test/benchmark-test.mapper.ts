import { Injectable } from '@nestjs/common';
import { DictionaryRefType } from '../settings/dictionary.types';
import {
  BenchmarkTestWithRelations,
  BenchmarkType,
  SubDatasetType,
} from './types';

@Injectable()
export class BenchmarkTestMapper {
  toDto(test: BenchmarkTestWithRelations): BenchmarkType {
    return {
      id: test.id,
      suiteId: test.benchmarkId,

      name: test.name,
      nameEn: test.nameEn,

      description: test.description ?? test.benchmark.description ?? '',
      descriptionEn: test.descriptionEn ?? test.benchmark.descriptionEn ?? '',

      shortDescription: test.shortDescription ?? undefined,
      taskDescription: test.taskDescription ?? undefined,

      codebase: {
        name: test.codebaseName ?? '',
        url: test.codebaseUrl ?? '',
      },

      metrics: test.metrics.map((item) => item.metric.name),

      examples: test.examples.map((item) => ({
        input: item.input,
        output: item.output,
        explanation: item.explanation ?? undefined,
      })),

      instructions: test.instructions ?? '',
      instructionsEn: test.instructionsEn ?? '',

      references: test.references.map((item) => ({
        title: item.title,
        url: item.url,
      })),

      links: test.links.map((item) => ({
        type: item.type,
        title: item.title,
        url: item.url,
      })),

      // ── Dictionary refs (single FKs) ──
      macroGroup: this.toRef(test.macroGroup),
      taskType: this.toRef(test.taskType),
      language: this.toRef(test.language),
      difficulty: this.toRef(test.difficulty),

      // ── Dictionary refs (m2m) ──
      subGroups: test.subGroups.map((item) => this.requireRef(item.subGroup)),
      abilityTaxons: test.abilityTaxons.map((item) =>
        this.requireRef(item.abilityTaxon)
      ),
      domains: test.domains.map((item) => this.requireRef(item.domain)),
      subdomains: test.subdomains.map((item) => this.requireRef(item.subdomain)),
      modalities: test.modalities.map((item) => this.requireRef(item.modality)),
      capabilities: test.capabilities.map((item) =>
        this.requireRef(item.capability)
      ),

      // ── Still-string m2m (untouched, see ticket §7) ──
      abilityTags: test.abilityTags.map((item) => item.tag),
      skills: test.skills.map((item) => item.skill),

      sizeInSamples: test.sizeInSamples ?? 0,
      medianSampleSizeWords: test.medianSampleSizeWords ?? 0,

      requestLengthDist: {
        min: test.requestLenMin ?? 0,
        median: test.requestLenMedian ?? 0,
        max: test.requestLenMax ?? 0,
      },

      responseLengthDist: {
        min: test.responseLenMin ?? 0,
        median: test.responseLenMedian ?? 0,
        max: test.responseLenMax ?? 0,
      },

      confidenceScore: test.confidenceScore ?? undefined,
      confidentialityLevel: test.confidentialityLevel ?? undefined,
      knowledgeLevel: test.knowledgeLevel ?? undefined,
      importance: test.importance ?? undefined,
      importanceComment: test.importanceComment ?? undefined,

      contextFieldFormat: test.contextFieldFormat ?? undefined,
      answerFieldFormat: test.answerFieldFormat ?? undefined,
      evaluationLogic: test.evaluationLogic ?? undefined,

      humanBaseline: test.humanBaseline ?? undefined,
      humanBaselineNotes: test.humanBaselineNotes ?? undefined,

      recommendedMetricsDescription: test.recommendedMetricsDescription ?? undefined,
      requiredGigaChatQualityLevel: test.requiredGigaChatQualityLevel ?? undefined,

      scores: this.toPrimaryScores(test),

      subDatasets: test.subDatasets.map((subset) => this.subDatasetToDto(subset)),

      gigaMetricAdapterName: test.gigaMetricsAdapterName ?? undefined,
      gigaMetricSetUrl: test.gigaMetricsSetUrl ?? undefined,
      gigaMetricLaunchCommand: test.gigaMetricsLaunchCommand ?? undefined,
      gigaMetricsCodebaseUrl: test.gigaMetricsCodebaseUrl ?? undefined,

      validationStatus: test.validationStatus ?? undefined,
      isGenerated: test.isGenerated,
      jiraTicketId: test.jiraTicketId ?? undefined,
      generatedAt: test.generatedAt?.toISOString(),
    };
  }

  toDtoList(tests: BenchmarkTestWithRelations[]): BenchmarkType[] {
    return tests.map((test) => this.toDto(test));
  }

  /**
   * Convert a nullable dictionary relation into a DictionaryRefType. Returns
   * null when the FK itself is null on the test row. Used for single-FK fields.
   */
  private toRef(
    value: DictionaryRefType | null | undefined
  ): DictionaryRefType | null {
    if (!value) return null;
    return { id: value.id, name: value.name, nameEn: value.nameEn };
  }

  /**
   * Variant used for m2m join rows, where the related dictionary is always
   * present (Prisma include guarantees it). Throws via plain assertion if
   * the include shape is broken.
   */
  private requireRef(value: DictionaryRefType): DictionaryRefType {
    if (!value) throw new Error('BUG: m2m Prisma include returned no relation — check benchmarkTestFullInclude');
    return { id: value.id, name: value.name, nameEn: value.nameEn };
  }

  private toPrimaryScores(test: BenchmarkTestWithRelations) {
    const byModel = new Map<
      string,
      {
        modelId: string;
        modelName: string;
        metricId?: string;
        metricName?: string;
        score: number;
        isOpenSource: boolean;
        isHumanBaseline?: boolean;
        obtainedAt?: string;
      }
    >();

    const primaryResults = test.metricResults.filter(
      (result) => 'primary' === result.metric.priority?.code
    );

    const results = primaryResults.length ? primaryResults : test.metricResults;

    for (const result of results) {
      if (byModel.has(result.modelId)) continue;

      byModel.set(result.modelId, {
        modelId: result.modelId,
        modelName: result.model.name,
        metricId: result.metricId,
        metricName: result.metric.name,
        score: Number(result.value),
        isOpenSource: result.model.isOpenSource,
        isHumanBaseline: 'human' === result.modelId,
        obtainedAt: result.obtainedAt.toISOString(),
      });
    }

    return [...byModel.values()];
  }

  private subDatasetToDto(
    subset: BenchmarkTestWithRelations['subDatasets'][number]
  ): SubDatasetType {
    return {
      id: subset.id,
      name: subset.name,
      nameEn: subset.nameEn ?? subset.name,
      description: subset.description ?? undefined,
      domains: subset.domains.map((item) => this.requireRef(item.domain)),
      subdomains: subset.subdomains.map((item) =>
        this.requireRef(item.subdomain)
      ),
      sizeInSamples: subset.sizeInSamples ?? 0,
      taskType: this.toRef(subset.taskType),
      examples: subset.examples.map((example) => ({
        input: example.input,
        output: example.output,
        explanation: example.explanation ?? undefined,
      })),
      scores: [],
    };
  }
}
