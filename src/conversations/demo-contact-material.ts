import { Prisma } from '@/generated/prisma/client';
import { isImportedDemoContext } from './conversation-access';
import { presentDemoRequest } from './demo-request';

const object = (value: unknown): Record<string, unknown> | null =>
  value !== null && 'object' === typeof value && !Array.isArray(value) ? value as Record<string, unknown> : null;
const fields = ['goal', 'scope', 'input_format', 'output_format', 'language', 'difficulty', 'evaluation', 'task_count'];

/** Only persisted server material is eligible; message text and browser payloads are never a fallback. */
export function demoContactMaterial(status: string, context: unknown): Prisma.InputJsonObject | null {
  const state = object(context);
  const imported = isImportedDemoContext(context);
  const prepared = presentDemoRequest(context);
  if (prepared && !imported) {
    return { kind: 'prepared_brief', revision: prepared.revision, preparedBrief: state!.prepared_brief as Prisma.InputJsonObject };
  }
  if ('completed' !== status || !imported) return null;
  const saved = object(state?.requirements);
  const requirements = Object.fromEntries(fields.flatMap(key =>
    'string' === typeof saved?.[key] && saved[key].trim() ? [[key, saved[key].trim()]] : []));
  if (['goal', 'scope', 'output_format', 'language', 'evaluation', 'task_count'].some(key => !requirements[key]) ||
      !/^[1-9]\d*$/.test(requirements.task_count) || Number(requirements.task_count) > 100) return null;
  return { kind: 'completed_demo', requirements };
}
