const labels = require('../data/ability-action-labels.json');

const oldMemory = 'Memory! Extended Context & Long-Horizon Understanding';
const newMemory = 'Memory, Extended Context & Long-Horizon Understanding';
const oldFinance = 'Финансы и банковское дело (ДОМЕН БЫЛ ДОБАВЛЕН ПОЗДНЕЕ, АКТУАЛЬНОСТЬ НЕ ПРОВЕРЯЛАСЬ)';
const newFinance = 'Финансы и банковское дело';
const oldDeepAnalyze = 'Часть батареи бенчмарков DeepAnalyze, тестирующая Data Science навыки';
// Missing metadata means an older API: fail closed before starting the batch.
const locked = test => test.specificationLocked !== false || test.scores?.length;

function restoreAbilityTags(tags) {
  const restored = [];
  for (let start = 0; start < tags.length;) {
    let end = start + 1;
    let value = tags[start];
    // Match only complete canonical actions; unknown/custom tags remain unchanged.
    for (let next = start + 1; next <= tags.length; next++) {
      const candidate = tags.slice(start, next).join(', ');
      if (Object.hasOwn(labels, candidate)) { value = candidate; end = next; }
    }
    if (!restored.includes(value)) restored.push(value);
    start = end;
  }
  return restored;
}

function planCatalogFixes({ suites, tests, domains, subdomains, macroGroups }) {
  const operations = [];
  const blocked = [];
  const add = (bug, path, before, after, method = 'PATCH') => operations.push({ bug, path, method, before, after });
  for (const suite of suites) {
    if (suite.name === oldDeepAnalyze) add('BUG-020', `/benchmarks/${suite.id}`, { name: suite.name }, { name: 'DeepAnalyze: Data Science' });
  }
  const canonicalMemory = macroGroups.find(row => row.name === newMemory || row.nameEn === newMemory);
  for (const group of macroGroups.filter(row => row.name === oldMemory || row.nameEn === oldMemory)) {
    if (canonicalMemory && canonicalMemory.id !== group.id) {
      blocked.push({ bug: 'BUG-028', id: group.id, reason: 'Canonical macro group already exists; inspect its hierarchy before merging' });
      continue;
    }
    const before = {}, after = {};
    for (const field of ['name', 'nameEn']) if (group[field] === oldMemory) { before[field] = oldMemory; after[field] = newMemory; }
    add('BUG-028', `/catalog/settings/taxonomy/macro-groups/${group.id}`, before, after);
  }

  const dirty = domains.filter(row => row.name === oldFinance);
  const clean = domains.filter(row => row.name === newFinance);
  if (dirty.length > 1 || clean.length > 1) {
    blocked.push({ bug: 'BUG-023', reason: 'Ambiguous finance domains; inspect UUIDs before changing references' });
  } else if (dirty.length) {
    const source = dirty[0], target = clean[0];
    if (!target) {
      const before = { name: source.name }, after = { name: newFinance };
      if (source.nameEn === oldFinance) { before.nameEn = oldFinance; after.nameEn = newFinance; }
      add('BUG-023', `/catalog/settings/domains/domains/${source.id}`, before, after);
    } else {
      const relatedTests = tests.filter(test => test.domains.some(domain => domain.id === source.id));
      const children = subdomains.filter(child => child.parentId === source.id);
      const collisions = children.filter(child => subdomains.some(other => other.parentId === target.id
        && ['name', 'nameEn'].some(field => other[field].toLocaleLowerCase() === child[field].toLocaleLowerCase())));
      if (relatedTests.some(locked) || collisions.length) {
        blocked.push({ bug: 'BUG-023', id: source.id, reason: 'Referenced Test is locked, its lock metadata is unavailable, or target subdomain names collide; maintenance review required' });
      } else {
        // Keep both parents valid while children move, then remove the old parent.
        for (const test of relatedTests) {
          const ids = test.domains.map(domain => domain.id);
          if (!ids.includes(target.id)) add('BUG-023', `/benchmark-tests/${test.id}`, { domainIds: ids }, { domainIds: [...ids, target.id] });
        }
        for (const child of children) add('BUG-023', `/catalog/settings/domains/subdomains/${child.id}`, { domainId: source.id }, { domainId: target.id });
        for (const test of relatedTests) {
          const ids = [...new Set([...test.domains.map(domain => domain.id), target.id])];
          add('BUG-023', `/benchmark-tests/${test.id}`, { domainIds: ids }, { domainIds: ids.filter(id => id !== source.id) });
        }
        add('BUG-023', `/catalog/settings/domains/domains/${source.id}`, { name: source.name }, null, 'DELETE');
      }
    }
  }
  for (const test of tests) {
    const after = restoreAbilityTags(test.abilityTags);
    if (JSON.stringify(after) === JSON.stringify(test.abilityTags)) continue;
    if (locked(test)) {
      blocked.push({ bug: 'BUG-029', id: test.id, reason: 'Test is locked or its lock metadata is unavailable; metadata maintenance review required' });
      continue;
    }
    add('BUG-029', `/benchmark-tests/${test.id}`, { abilityTags: test.abilityTags }, { abilityTags: after });
  }
  return { operations, blocked };
}

module.exports = { restoreAbilityTags, planCatalogFixes, oldMemory, newMemory };
