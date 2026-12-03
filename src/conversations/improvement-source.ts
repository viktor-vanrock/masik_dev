import { BenchmarkType } from '@/catalog/benchmark-test/types';
import { Prisma } from '@/generated/prisma/client';

export const REQUIREMENT_KEYS = ['goal', 'scope', 'input_format', 'output_format', 'language', 'difficulty', 'evaluation', 'task_count'] as const;
export type ImprovementSource = {
  testId: string;
  revision: number;
  name: string;
  description: string;
  specification: Partial<Record<typeof REQUIREMENT_KEYS[number], string>>;
  examples: BenchmarkType['examples'];
  references: BenchmarkType['references'];
  taskProperties: Prisma.InputJsonObject;
  recommendation?: { id: string; startedAt: string };
};

export function improvementSource(value: unknown): ImprovementSource | null {
  if (!value || 'object' !== typeof value || Array.isArray(value)) return null;
  const source = value as ImprovementSource;
  return 'string' === typeof source.testId && 'string' === typeof source.name && Number.isInteger(source.revision)
    && source.specification && 'object' === typeof source.specification && Array.isArray(source.examples)
    ? source : null;
}

export function presentSourceTest(value: unknown) {
  const source = improvementSource(value);
  return source ? { testId: source.testId, name: source.name, revision: source.revision } : undefined;
}

export function sourceRequirements(test: BenchmarkType): ImprovementSource['specification'] {
  const values = {
    goal: test.taskDescription || test.shortDescription || test.description,
    scope: test.domains.map(({ name }) => name).join(', '),
    input_format: test.contextFieldFormat,
    output_format: test.answerFieldFormat,
    language: test.language?.name,
    difficulty: test.difficulty?.name,
    evaluation: test.evaluationLogic || test.metrics.join(', '),
  };
  return Object.fromEntries(Object.entries(values).filter(([, value]) => value?.trim() && value.length <= 4000));
}
