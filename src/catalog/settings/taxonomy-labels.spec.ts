import { abilityTagAliases, canonicalAbilityTags, localizeTaxonomyRef, taxonomyNames } from './taxonomy-labels';
import { TAXONOMY_TRANSLATIONS } from './taxonomy-translations';

describe('Approved bilingual taxonomy', () => {
  it('round trips every approved label in either language without changing identity', () => {
    for (const group of Object.keys(TAXONOMY_TRANSLATIONS) as (keyof typeof TAXONOMY_TRANSLATIONS)[]) {
      for (const [en, ru] of Object.entries(TAXONOMY_TRANSLATIONS[group])) {
        expect(taxonomyNames(group, `  ${ru.toUpperCase()}  `)).toEqual({ name: ru, nameEn: en });
        expect(localizeTaxonomyRef(group, { id: 'same-id', name: en, nameEn: en })).toEqual({ id: 'same-id', name: ru, nameEn: en });
      }
    }
  });

  it('retains custom labels and canonicalizes approved and legacy translations once', () => {
    expect(canonicalAbilityTags([
      'Analyze time-series patterns and forecast sequences',
      'Выявлять закономерности во временных рядах и прогнозировать следующие значения',
      'Анализировать паттерны временных рядов и прогнозировать последовательности',
      'custom tag',
    ])).toEqual(['Analyze time-series patterns and forecast sequences', 'custom tag']);
    expect(abilityTagAliases(['Выявлять закономерности во временных рядах и прогнозировать следующие значения'])).toEqual(expect.arrayContaining([
      'Analyze time-series patterns and forecast sequences',
      'анализировать паттерны временных рядов и прогнозировать последовательности',
    ]));
  });

  it('preserves an explicit custom English identity when its Russian name matches an approved label', () => {
    const custom = { id: 'custom-id', name: 'Базовые текстовые способности', nameEn: 'Custom editorial macro' };
    expect(localizeTaxonomyRef('macroGroups', custom)).toEqual(custom);
    for (const nameEn of ['', 'Text Foundational Capabilities']) {
      expect(localizeTaxonomyRef('macroGroups', { id: 'legacy-id', name: 'Text Foundational Capabilities', nameEn }))
        .toEqual({ id: 'legacy-id', name: 'Базовые текстовые способности', nameEn: 'Text Foundational Capabilities' });
    }
  });
});
