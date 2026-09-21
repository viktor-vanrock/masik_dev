import { Prisma } from '@/generated/prisma/client';

const dictionaryNameSelect = {
  name: true,
  nameEn: true,
} as const;

export const benchmarkSearchSourceSelect = {
  id: true,
  name: true,
  nameEn: true,
  description: true,
  descriptionEn: true,
  shortDescription: true,
  taskDescription: true,
  instructions: true,
  instructionsEn: true,
  contextFieldFormat: true,
  answerFieldFormat: true,
  evaluationLogic: true,
  recommendedMetricsDescription: true,
  requiredGigaChatQualityLevel: true,
  validationStatus: true,
  deletedAt: true,
  updatedAt: true,
  benchmark: {
    select: {
      name: true,
      nameEn: true,
      description: true,
      descriptionEn: true,
      deletedAt: true,
    },
  },
  macroGroup: { select: dictionaryNameSelect },
  taskType: { select: dictionaryNameSelect },
  language: { select: dictionaryNameSelect },
  difficulty: { select: dictionaryNameSelect },
  skills: {
    select: { skill: true },
    orderBy: { sortOrder: 'asc' },
  },
  abilityTags: {
    select: { tag: true },
    orderBy: { sortOrder: 'asc' },
  },
  subGroups: {
    select: { subGroup: { select: dictionaryNameSelect } },
    orderBy: { sortOrder: 'asc' },
  },
  abilityTaxons: {
    select: { abilityTaxon: { select: dictionaryNameSelect } },
    orderBy: { sortOrder: 'asc' },
  },
  domains: {
    select: { domain: { select: dictionaryNameSelect } },
    orderBy: { sortOrder: 'asc' },
  },
  subdomains: {
    select: { subdomain: { select: dictionaryNameSelect } },
    orderBy: { sortOrder: 'asc' },
  },
  modalities: {
    select: { modality: { select: dictionaryNameSelect } },
    orderBy: { sortOrder: 'asc' },
  },
  capabilities: {
    select: { capability: { select: dictionaryNameSelect } },
    orderBy: { sortOrder: 'asc' },
  },
  subDatasets: {
    select: {
      name: true,
      nameEn: true,
      description: true,
      split: true,
      taskType: { select: dictionaryNameSelect },
      domains: {
        select: { domain: { select: dictionaryNameSelect } },
        orderBy: { sortOrder: 'asc' },
      },
      subdomains: {
        select: { subdomain: { select: dictionaryNameSelect } },
        orderBy: { sortOrder: 'asc' },
      },
    },
    orderBy: { sortOrder: 'asc' },
  },
} satisfies Prisma.BenchmarkTestSelect;

export type BenchmarkSearchSource = Prisma.BenchmarkTestGetPayload<{
  select: typeof benchmarkSearchSourceSelect;
}>;

export type EmbeddingVector = Readonly<{
  values: readonly number[];
  dimensions: number;
  model: string;
}>;

export type BenchmarkRetrievalCandidate = Readonly<{
  benchmarkId: string;
  document: string;
  score: number;
  sourceUpdatedAt: string;
}>;

export type BenchmarkRetrievalResult = Readonly<{
  candidates: readonly BenchmarkRetrievalCandidate[];
  retrievalVersion: string;
  durationMs: number;
  fallbackReason?: 'embedding_failed' | 'hybrid_search_failed' | 'hybrid_search_empty';
}>;

export type SearchDocumentUpsert = Readonly<{
  benchmarkTestId: string;
  documentText: string;
  contentHash: string;
  embedding: readonly number[];
  embeddingSpecId: string;
  sourceUpdatedAt: Date;
}>;

export type SearchDocumentRow = Readonly<{
  benchmarkId: string;
  document: string;
  vectorScore: number;
  score: number;
  sourceUpdatedAt: Date;
}>;
