const { test } = require('node:test');
const assert = require('node:assert/strict');
const { restoreAbilityTags, planCatalogFixes, oldMemory, newMemory } = require('./lib/qa-catalog-fixes.cjs');
const labels = require('./data/ability-action-labels.json');
const empty = () => ({ suites: [], tests: [], domains: [], subdomains: [], macroGroups: [] });

test('restores complete canonical actions and preserves unknown custom labels', () => {
  const tags = ['Apply integrated physical', 'causal and social commonsense', 'Custom, domain-specific action'];
  assert.deepEqual(restoreAbilityTags(tags), ['Apply integrated physical, causal and social commonsense', 'Custom, domain-specific action']);
  assert.deepEqual(restoreAbilityTags(restoreAbilityTags(tags)), restoreAbilityTags(tags));
});

test('every source Test action is whole, canonical and has an existing Russian translation', () => {
  const source = require('../gigametrics_catalogue_q2_green.json');
  for (const test of source.BenchmarkTest) {
    assert.deepEqual(restoreAbilityTags(test.abilityTags), test.abilityTags, test.name);
    for (const action of test.abilityTags) assert.ok(labels[action], `${test.name}: ${action}`);
  }
  assert.equal(source.taxonomy.MacroGroup.some(group => group.name === oldMemory), false);
});

test('finance domain merge rewrites Test and child references before soft deletion', () => {
  const state = empty();
  state.domains = [{ id: 'old', name: 'Финансы и банковское дело (ДОМЕН БЫЛ ДОБАВЛЕН ПОЗДНЕЕ, АКТУАЛЬНОСТЬ НЕ ПРОВЕРЯЛАСЬ)', nameEn: 'old' }, { id: 'new', name: 'Финансы и банковское дело', nameEn: 'Finance' }];
  state.subdomains = [{ id: 'child', parentId: 'old', name: 'Банки', nameEn: 'Banks' }];
  state.tests = [{ id: 'test', domains: [{ id: 'old' }, { id: 'new' }], abilityTags: [], scores: [], specificationLocked: false }];
  const { operations, blocked } = planCatalogFixes(state);
  assert.deepEqual(blocked, []);
  assert.deepEqual(operations.map(op => [op.method, op.after]), [['PATCH', { domainId: 'new' }], ['PATCH', { domainIds: ['new'] }], ['DELETE', null]]);
  state.tests[0].scores = [{ score: 1 }];
  assert.equal(planCatalogFixes(state).blocked.length, 1);
  assert.equal(planCatalogFixes(state).operations.length, 0);
});

test('moving a domain preserves valid Test/subdomain relationships through every intermediate patch', () => {
  const state = empty();
  state.domains = [{ id: 'old', name: 'Финансы и банковское дело (ДОМЕН БЫЛ ДОБАВЛЕН ПОЗДНЕЕ, АКТУАЛЬНОСТЬ НЕ ПРОВЕРЯЛАСЬ)' }, { id: 'new', name: 'Финансы и банковское дело' }];
  state.subdomains = [{ id: 'child', parentId: 'old', name: 'Банки', nameEn: 'Banks' }];
  state.tests = [{ id: 'test', domains: [{ id: 'old' }], subdomains: [{ id: 'child' }], abilityTags: [], scores: [], specificationLocked: false }];
  const { operations, blocked } = planCatalogFixes(state);
  assert.deepEqual(blocked, []);
  assert.deepEqual(operations.map(op => op.after), [{ domainIds: ['old', 'new'] }, { domainId: 'new' }, { domainIds: ['new'] }, null]);
  for (const operation of operations) {
    if (operation.after?.domainIds) state.tests[0].domains = operation.after.domainIds.map(id => ({ id }));
    if (operation.after?.domainId) state.subdomains[0].parentId = operation.after.domainId;
    assert.ok(state.tests[0].domains.some(domain => domain.id === state.subdomains[0].parentId));
  }
  state.domains = state.domains.filter(domain => domain.id !== 'old');
  assert.deepEqual(planCatalogFixes(state), { operations: [], blocked: [] });
});

test('blocks a child-name collision rather than overwriting a taxonomy branch', () => {
  const state = empty();
  state.domains = [{ id: 'old', name: 'Финансы и банковское дело (ДОМЕН БЫЛ ДОБАВЛЕН ПОЗДНЕЕ, АКТУАЛЬНОСТЬ НЕ ПРОВЕРЯЛАСЬ)' }, { id: 'new', name: 'Финансы и банковское дело' }];
  state.subdomains = [{ id: 'a', parentId: 'old', name: 'Банки', nameEn: 'Banks' }, { id: 'b', parentId: 'new', name: 'Банки', nameEn: 'Banks' }];
  assert.equal(planCatalogFixes(state).blocked.length, 1);
  assert.deepEqual(planCatalogFixes(state).operations, []);
});

test('preflight blocks persisted locks and missing lock metadata even when displayed scores are empty', () => {
  for (const specificationLocked of [true, undefined, null, 'false']) {
    const state = empty();
    state.domains = [{ id: 'old', name: 'Финансы и банковское дело (ДОМЕН БЫЛ ДОБАВЛЕН ПОЗДНЕЕ, АКТУАЛЬНОСТЬ НЕ ПРОВЕРЯЛАСЬ)' }, { id: 'new', name: 'Финансы и банковское дело' }];
    state.tests = [
      { id: 'unlocked', domains: [{ id: 'old' }], abilityTags: [], scores: [], specificationLocked: false },
      { id: 'locked', domains: [{ id: 'old' }], abilityTags: ['Apply integrated physical', 'causal and social commonsense'], scores: [], specificationLocked },
    ];
    const plan = planCatalogFixes(state);
    assert.deepEqual(plan.blocked.map(item => item.bug), ['BUG-023', 'BUG-029']);
    assert.deepEqual(plan.operations, []);
  }
});

test('exact metadata corrections keep identity and are idempotent', () => {
  const state = empty();
  state.suites = [{ id: 'suite', name: 'Часть батареи бенчмарков DeepAnalyze, тестирующая Data Science навыки' }];
  state.macroGroups = [{ id: 'macro', name: oldMemory, nameEn: oldMemory }];
  const first = planCatalogFixes(state);
  assert.equal(first.operations.length, 2);
  assert.deepEqual(first.operations[1].after, { name: newMemory, nameEn: newMemory });
  Object.assign(state.suites[0], first.operations[0].after);
  Object.assign(state.macroGroups[0], first.operations[1].after);
  assert.deepEqual(planCatalogFixes(state), { operations: [], blocked: [] });
});
