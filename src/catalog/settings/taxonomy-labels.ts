import { LEGACY_ABILITY_TAG_ALIASES, TAXONOMY_TRANSLATIONS } from './taxonomy-translations';

export type TaxonomyGroup = keyof typeof TAXONOMY_TRANSLATIONS;
export const taxonomyKey = (value: string): string => value.trim().replace(/\s+/g, ' ').toLowerCase();

const labels = Object.fromEntries(
  Object.entries(TAXONOMY_TRANSLATIONS).map(([group, pairs]) => [
    group,
    new Map(Object.entries(pairs).flatMap(([en, ru]) => [
      [taxonomyKey(en), { name: ru, nameEn: en }],
      [taxonomyKey(ru), { name: ru, nameEn: en }],
    ])),
  ])
) as Record<TaxonomyGroup, Map<string, { name: string; nameEn: string }>>;

for (const [ru, en] of Object.entries(LEGACY_ABILITY_TAG_ALIASES)) {
  labels.abilityTags.set(taxonomyKey(ru), labels.abilityTags.get(taxonomyKey(en)) ?? { name: ru, nameEn: en });
}

export function taxonomyNames(group: TaxonomyGroup, value: string) {
  return labels[group].get(taxonomyKey(value));
}

export function localizeTaxonomyRef<T extends { name: string; nameEn: string }>(group: TaxonomyGroup, ref: T): T {
  const names = taxonomyNames(group, ref.nameEn) ??
    (!ref.nameEn.trim() || taxonomyKey(ref.nameEn) === taxonomyKey(ref.name) ? taxonomyNames(group, ref.name) : undefined);
  return names ? { ...ref, ...names } : ref;
}

export function canonicalAbilityTags(values: readonly string[]): string[] {
  return [...new Set(values.map((value) => taxonomyNames('abilityTags', value)?.nameEn ?? value))];
}

export function abilityTagAliases(values: readonly string[]): string[] {
  const wanted = new Set(canonicalAbilityTags(values).map(taxonomyKey));
  const aliases = [...values];
  for (const [alias, names] of labels.abilityTags) {
    if (wanted.has(taxonomyKey(names.nameEn))) aliases.push(alias, names.name, names.nameEn);
  }
  return [...new Set(aliases)];
}
