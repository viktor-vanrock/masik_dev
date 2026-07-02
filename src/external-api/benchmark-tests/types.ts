import { Prisma } from '@/generated/prisma/client';

const dictRefSelect = { id: true, name: true, nameEn: true } as const;

export const externalBenchmarkTestInclude = {
  benchmark: true,
  macroGroup: { select: dictRefSelect },
  taskType: { select: dictRefSelect },
  language: { select: dictRefSelect },
  difficulty: { select: dictRefSelect },
  skills: {
    orderBy: { sortOrder: 'asc' },
  },
  abilityTaxons: {
    orderBy: { sortOrder: 'asc' },
    include: { abilityTaxon: { select: dictRefSelect } },
  },
  abilityTags: {
    orderBy: { sortOrder: 'asc' },
  },
  subGroups: {
    orderBy: { sortOrder: 'asc' },
    include: { subGroup: { select: dictRefSelect } },
  },
  domains: {
    orderBy: { sortOrder: 'asc' },
    include: { domain: { select: dictRefSelect } },
  },
  subdomains: {
    orderBy: { sortOrder: 'asc' },
    include: { subdomain: { select: dictRefSelect } },
  },
  modalities: {
    orderBy: { sortOrder: 'asc' },
    include: { modality: { select: dictRefSelect } },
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
