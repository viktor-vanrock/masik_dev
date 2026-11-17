import { normalizeBenchmarkName } from './conversation-specification';

export function presentConversationTitle<T extends { title?: string | null }>(conversation: T, context: unknown): T {
  if (conversation.title?.trim()) return conversation;
  const name = context && 'object' === typeof context && !Array.isArray(context)
    ? normalizeBenchmarkName((context as Record<string, unknown>).benchmark_name) : undefined;
  return name ? { ...conversation, title: name.slice(0, 255) } : conversation;
}
