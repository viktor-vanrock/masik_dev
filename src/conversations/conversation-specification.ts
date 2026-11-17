import { improvementSource } from './improvement-source';

export interface ConversationSpecification {
  goal?: string;
  domain?: string;
  language?: string;
  metric?: string;
  taskFormat?: string;
  name?: string;
  scenario?: 'create' | 'modify';
  base?: string;
}

export const DEFAULT_BENCHMARK_NAME = 'Новый бенчмарк';

export function normalizeBenchmarkName(value: unknown): string | undefined {
  if ('string' !== typeof value || !value.trim() || ['null', 'none', 'undefined'].includes(value.trim().toLowerCase())) return undefined;
  return value.trim();
}

export function presentConversationSpecification(context: unknown, sourceValue?: unknown): ConversationSpecification {
  const specification: ConversationSpecification = {};
  const source = improvementSource(sourceValue);
  const snapshot = context && 'object' === typeof context && !Array.isArray(context) ? context as Record<string, unknown> : {};
  const requirements = snapshot.requirements ?? source?.specification;
  if (requirements && 'object' === typeof requirements && !Array.isArray(requirements)) {
    for (const [source, target] of [
      ['goal', 'goal'],
      ['scope', 'domain'],
      ['language', 'language'],
      ['evaluation', 'metric'],
      ['output_format', 'taskFormat'],
    ] as const) {
      const value = (requirements as Record<string, unknown>)[source];
      if ('string' === typeof value && value.trim()) specification[target] = value.trim();
    }
  }
  const name = normalizeBenchmarkName(snapshot.benchmark_name);
  if (name) specification.name = name;
  else if (true === snapshot.creation_requested || source) specification.name = DEFAULT_BENCHMARK_NAME;
  if (true === snapshot.creation_requested) specification.scenario = 'create';
  if (source) { specification.scenario = 'modify'; specification.base = source.name; }
  return specification;
}
