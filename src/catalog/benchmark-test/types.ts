import { Prisma } from '@/generated/prisma/client';
import { DictionaryRefType } from '../settings/dictionary.types';

export type ModelScoreType = {
  modelId: string;
  modelName: string;
  metricId?: string;
  metricName?: string;
  score: number;
  isOpenSource: boolean;
  isHumanBaseline?: boolean;
  obtainedAt?: string;
};

export type BenchmarkExampleType = {
  input: string;
  output: string;
  explanation?: string;
};

export type BenchmarkReferenceType = {
  title: string;
  url: string;
};

export type BenchmarkLinkType = {
  type: string;
  title: string;
  url: string;
};

export type BenchmarkLengthDistributionType = {
  min: number;
  median: number;
  max: number;
};

export type SubDatasetType = {
  id: string;
  name: string;
  nameEn: string;
  description?: string;
  domains: DictionaryRefType[];
  subdomains: DictionaryRefType[];
  sizeInSamples: number;
  taskType: DictionaryRefType | null;
  examples?: BenchmarkExampleType[];
  scores?: ModelScoreType[];
};

export type CodeBaseType = {
  name: string;
  url: string;
};

export type BenchmarkType = {
  id: string;
  suiteId?: string;

  name: string;
  nameEn: string;

  description: string;
  descriptionEn: string;

  shortDescription?: string;
  taskDescription?: string;

  codebase: CodeBaseType;

  metrics: string[];
  examples: BenchmarkExampleType[];

  instructions: string;
  instructionsEn: string;

  references: BenchmarkReferenceType[];
  links: BenchmarkLinkType[];

  macroGroup: DictionaryRefType | null;
  subGroups: DictionaryRefType[];
  abilityTaxons: DictionaryRefType[];

  taskType: DictionaryRefType | null;
  modalities: DictionaryRefType[];
  language: DictionaryRefType | null;
  difficulty: DictionaryRefType | null;
  capabilities: DictionaryRefType[];

  domains: DictionaryRefType[];
  subdomains: DictionaryRefType[];

  abilityTags: string[];
  skills: string[];

  sizeInSamples: number;
  medianSampleSizeWords: number;

  requestLengthDist: BenchmarkLengthDistributionType;
  responseLengthDist: BenchmarkLengthDistributionType;

  confidenceScore?: number;
  confidentialityLevel?: string;
  knowledgeLevel?: string;
  importance?: string;
  importanceComment?: string;

  contextFieldFormat?: string;
  answerFieldFormat?: string;
  evaluationLogic?: string;

  humanBaseline?: number;
  humanBaselineNotes?: string;

  recommendedMetricsDescription?: string;
  requiredGigaChatQualityLevel?: string;

  scores: ModelScoreType[];
  subDatasets: SubDatasetType[];

  gigaMetricAdapterName?: string;
  gigaMetricSetUrl?: string;
  gigaMetricLaunchCommand?: string;
  gigaMetricsCodebaseUrl?: string;

  validationStatus?: string;
  isGenerated: boolean;
  jiraTicketId?: string;
  generatedAt?: string;
};

export type BenchmarkTestFilterOptionsType = {
  macroGroups: DictionaryRefType[];
  subGroups: Array<DictionaryRefType & { macroGroupId: string }>;
  abilityTaxons: DictionaryRefType[];
  taskTypes: DictionaryRefType[];
  modalities: DictionaryRefType[];
  languages: DictionaryRefType[];
  difficulties: DictionaryRefType[];
  capabilities: DictionaryRefType[];
  domains: DictionaryRefType[];
  subdomains: Array<DictionaryRefType & { domainId: string }>;
  skills: string[];
  abilityTags: string[];
};

const dictRefSelect = {
  id: true,
  name: true,
  nameEn: true,
} as const;

export const benchmarkTestFullInclude = {
  benchmark: true,

  macroGroup: { select: dictRefSelect },
  taskType: { select: dictRefSelect },
  language: { select: dictRefSelect },
  difficulty: { select: dictRefSelect },

  skills: {
    orderBy: { sortOrder: 'asc' },
  },
  abilityTags: {
    orderBy: { sortOrder: 'asc' },
  },

  subGroups: {
    orderBy: { sortOrder: 'asc' },
    include: { subGroup: { select: dictRefSelect } },
  },
  abilityTaxons: {
    orderBy: { sortOrder: 'asc' },
    include: { abilityTaxon: { select: dictRefSelect } },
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
  capabilities: {
    orderBy: { sortOrder: 'asc' },
    include: { capability: { select: dictRefSelect } },
  },

  projectGroups: {
    orderBy: { sortOrder: 'asc' },
  },
  featureLabels: {
    orderBy: { sortOrder: 'asc' },
  },
  metrics: {
    orderBy: { sortOrder: 'asc' },
    include: {
      metric: true,
    },
  },
  metricResults: {
    orderBy: { obtainedAt: 'desc' },
    include: {
      metric: {
        include: {
          priority: true,
          direction: true,
        },
      },
      model: true,
    },
  },
  examples: {
    where: { subsetId: null },
    orderBy: { sortOrder: 'asc' },
  },
  references: {
    orderBy: { sortOrder: 'asc' },
  },
  links: {
    orderBy: { sortOrder: 'asc' },
  },
  subDatasets: {
    orderBy: { sortOrder: 'asc' },
    include: {
      taskType: { select: dictRefSelect },
      domains: {
        orderBy: { sortOrder: 'asc' },
        include: { domain: { select: dictRefSelect } },
      },
      subdomains: {
        orderBy: { sortOrder: 'asc' },
        include: { subdomain: { select: dictRefSelect } },
      },
      examples: {
        orderBy: { sortOrder: 'asc' },
      },
    },
  },
} satisfies Prisma.BenchmarkTestInclude;

export type BenchmarkTestWithRelations = Prisma.BenchmarkTestGetPayload<{
  include: typeof benchmarkTestFullInclude;
}>;
