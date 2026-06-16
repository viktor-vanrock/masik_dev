import { Injectable } from '@nestjs/common';
import { ExternalBenchmarkTestDto } from './dto/externalBenchmarkTestResponseDto.dto';
import { ExternalBenchmarkTestWithRelations } from './types';

@Injectable()
export class ExternalBenchmarkTestsMapper {
  toDto(test: ExternalBenchmarkTestWithRelations): ExternalBenchmarkTestDto {
    return {
      id: test.id,

      benchmark: {
        id: test.benchmark.id,
        name: test.benchmark.name,
        nameEn: test.benchmark.nameEn,
        description: test.benchmark.description ?? undefined,
        descriptionEn: test.benchmark.descriptionEn ?? undefined,
      },

      name: test.name,
      nameEn: test.nameEn,
      description: test.description ?? undefined,
      descriptionEn: test.descriptionEn ?? undefined,
      shortDescription: test.shortDescription ?? undefined,
      taskDescription: test.taskDescription ?? undefined,

      taskType: test.taskType ?? undefined,
      language: test.language ?? undefined,
      difficulty: test.difficulty ?? undefined,

      sizeInSamples: test.sizeInSamples ?? undefined,
      medianSampleSizeWords: test.medianSampleSizeWords ?? undefined,

      fewShot: test.fewShot,
      rag: test.rag,
      tools: test.tools,
      reasoning: test.reasoning,
      longContext: test.longContext,

      validationStatus: test.validationStatus ?? undefined,

      taxonomy: {
        macroGroup: test.macroGroup ?? undefined,
        subGroups: test.subGroups.map((item) => item.subGroup),
        skills: test.skills.map((item) => item.skill),
        abilityTaxons: test.abilityTaxons.map((item) => item.taxon),
        abilityTags: test.abilityTags.map((item) => item.tag),
        domains: test.domains.map((item) => item.domain),
        subdomains: test.subdomains.map((item) => item.subdomain),
        modalities: test.modalities.map((item) => ({
          modality: item.modality,
          direction: item.direction,
        })),
      },

      metrics: test.metrics.map((item) => ({
        id: item.metric.id,
        name: item.metric.name,
        displayName: item.metric.displayName ?? undefined,
        priority: item.metric.priority?.code,
        direction: item.metric.direction?.code,
      })),

      gigaMetrics: {
        codebaseUrl: test.gigaMetricsCodebaseUrl ?? undefined,
        adapterName: test.gigaMetricsAdapterName ?? undefined,
        setUrl: test.gigaMetricsSetUrl ?? undefined,
        launchCommand: test.gigaMetricsLaunchCommand ?? undefined,
      },

      links: test.links.map((item) => ({
        type: item.type,
        title: item.title,
        url: item.url,
      })),

      createdAt: test.createdAt.toISOString(),
      updatedAt: test.updatedAt.toISOString(),
    };
  }

  toDtoList(tests: ExternalBenchmarkTestWithRelations[]) {
    return tests.map((test) => this.toDto(test));
  }
}
