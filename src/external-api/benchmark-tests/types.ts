import { Prisma } from '@/generated/prisma/client';

export const externalBenchmarkTestInclude = {
  benchmark: true,
  skills: {
    orderBy: { sortOrder: 'asc' },
  },
  abilityTaxons: {
    orderBy: { sortOrder: 'asc' },
  },
  abilityTags: {
    orderBy: { sortOrder: 'asc' },
  },
  subGroups: {
    orderBy: { sortOrder: 'asc' },
  },
  domains: {
    orderBy: { sortOrder: 'asc' },
  },
  subdomains: {
    orderBy: { sortOrder: 'asc' },
  },
  modalities: {
    orderBy: { sortOrder: 'asc' },
  },
  metrics: {
    orderBy: { sortOrder: 'asc' },
    include: {
      metric: {
        include: {
          priority: true,
          direction: true,
        },
      },
    },
  },
  links: {
    orderBy: { sortOrder: 'asc' },
  },
} satisfies Prisma.BenchmarkTestInclude;

export type ExternalBenchmarkTestWithRelations =
  Prisma.BenchmarkTestGetPayload<{
    include: typeof externalBenchmarkTestInclude;
  }>;

export enum ExternalBenchmarkTestField {
  Id = 'id',
  BenchmarkId = 'benchmarkId',
  Name = 'name',
  NameEn = 'nameEn',
  MacroGroup = 'macroGroup',
  TaskType = 'taskType',
  Language = 'language',
  Difficulty = 'difficulty',
  KnowledgeLevel = 'knowledgeLevel',
  ConfidentialityLevel = 'confidentialityLevel',
  Importance = 'importance',
  ValidationStatus = 'validationStatus',
  FewShot = 'fewShot',
  Rag = 'rag',
  Tools = 'tools',
  Reasoning = 'reasoning',
  LongContext = 'longContext',
  IsGenerated = 'isGenerated',

  Skills = 'skills',
  AbilityTaxons = 'abilityTaxons',
  AbilityTags = 'abilityTags',
  SubGroups = 'subGroups',
  Domains = 'domains',
  Subdomains = 'subdomains',
  Modalities = 'modalities',
  MetricNames = 'metricNames',
  LinkTypes = 'linkTypes'
}

export const EXTERNAL_BENCHMARK_TEST_FIELDS = Object.values(
  ExternalBenchmarkTestField
);
