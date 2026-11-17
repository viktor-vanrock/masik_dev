'use strict';
const { isDeepStrictEqual } = require('node:util');
const deepAnalyze = require('../data/q4-deepanalyze.json');
const SOURCE_SHA256 = '5ba9f9e890ec631e7a00b11b1312e3a964c7ac7a9ac28782dd881db0ff3088d8';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const normalize = value => String(value ?? '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/ +/g, ' ');
const empty = value => value == null || (typeof value === 'string' && !value.trim());
const positiveInteger = value => Number.isSafeInteger(value) && value > 0;
function integerSize(value) {
  if (typeof value === 'number') return positiveInteger(value) ? value : null;
  if (typeof value !== 'string' || !/^\s*\d[\d\s]*\s*$/u.test(value)) return null;
  const result = Number(value.replace(/\s/gu, ''));
  return positiveInteger(result) ? result : null;
}

function sourceExample(text, row) {
  const provenance = `Источник: Каталог Q4, строка ${row}.`;
  // Only one explicit, line-delimited pair is parsed. Everything else remains verbatim.
  const input = '(?:input|question|вход(?:ные данные)?|вопрос)(?:\\s*\\((?:input|question)\\))?';
  const output = '(?:output|answer|выход(?:ные данные)?|(?:правильный |верный )?ответ)(?:\\s*\\((?:output|answer)\\))?';
  const markers = [...text.matchAll(new RegExp(`(?:^|\\n)[ \\t]*(?:${input}|${output})[ \\t]*[:：]`, 'giu'))];
  const pair = text.match(new RegExp(`^\\s*${input}[ \\t]*[:：]\\s*([\\s\\S]+?)\\n[ \\t]*${output}[ \\t]*[:：]\\s*([\\s\\S]+?)\\s*$`, 'iu'));
  const mixedSections = /(?:^|\n)\s*(?:instructions?|chain_of_thought|solution|explanation|context|domain|subdomain|решение|объяснение|инструкция|контекст)\s*[:：]/iu.test(text);
  if (!mixedSections && markers.length === 2 && pair && pair[1].trim() && pair[2].trim()
    && !/(?:^|\n)\s*(?:example|пример)\s*\d/iu.test(pair[2])) {
    return { mode: 'explicit_pair', value: { input: pair[1].trim(), output: pair[2].trim(), explanation: provenance } };
  }
  return { mode: 'verbatim_reference', value: { input: text, output: '',
    explanation: `${provenance} Эталонный ответ в исходной таблице не указан или не может быть однозначно выделен; сохранён справочный пример дословно.` } };
}

function uniqueById(rows, label) {
  const result = new Map();
  for (const row of rows) {
    if (!uuid.test(row.id) || result.has(row.id)) throw Error(`Invalid or duplicate ${label} UUID`);
    result.set(row.id, row);
  }
  return result;
}
function exactSuiteMatches(suite, row) {
  return [suite?.name, suite?.nameEn].some(value => normalize(value) === normalize(row.suite_name));
}
function suiteMatches(suite, row) {
  const name = normalize(row.suite_name);
  return exactSuiteMatches(suite, row)
    || (name === 'deepanalyze' && [suite?.name, suite?.nameEn].some(value => normalize(value).includes('deepanalyze')));
}

function planQ4Import({ source, tests, suites }) {
  if (source.summary?.source_sha256 !== SOURCE_SHA256 || !Array.isArray(source.source_rows)) throw Error('Unexpected Q4 source hash or schema');
  const testById = uniqueById(tests, 'Test'), suiteById = uniqueById(suites, 'Suite');
  const rows = source.source_rows.filter(row => row.effective_test_name);
  if (new Set(rows.map(row => row.row)).size !== rows.length) throw Error('Duplicate Q4 source row');
  const operations = [], blocked = [], preserved = [];
  const add = (kind, entity, before, after, sourceRows, extra = {}) => {
    if (Object.keys(after).length) operations.push({ kind, id: entity.id, name: entity.name,
      path: `/${kind === 'test' ? 'benchmark-tests' : 'benchmarks'}/${entity.id}`, method: 'PATCH',
      before, after, sourceRows, ...extra });
  };
  for (const test of testById.values()) {
    const names = new Set([test.name, test.nameEn].map(normalize).filter(Boolean));
    let candidates = rows.filter(row => names.has(normalize(row.effective_test_name)));
    const parenthetical = candidates.length === 0;
    if (parenthetical) candidates = rows.filter(row => exactSuiteMatches(suiteById.get(test.suiteId), row)
      && [...row.effective_test_name.matchAll(/\(([^()]*)\)/gu)].some(match => names.has(normalize(match[1]))));
    const scoped = candidates.filter(row => suiteMatches(suiteById.get(test.suiteId), row));
    const row = scoped.length === 1 ? scoped[0] : candidates.length === 1 ? candidates[0] : null;
    if (!row) {
      blocked.push({ kind: 'test', id: test.id, name: test.name, reason: candidates.length ? 'ambiguous_name_or_version' : 'unmatched_name_or_version', sourceRows: candidates.map(r => r.row) });
      continue;
    }
    const before = {}, after = {}, exampleModes = [];
    const put = (field, value) => { before[field] = test[field] ?? null; after[field] = value; };
    const size = integerSize(row.size_raw);
    if (size !== null && test.sizeInSamples === 0) put('sizeInSamples', size);
    else if (size !== null && test.sizeInSamples !== size) blocked.push({ kind: 'test', id: test.id, field: 'sizeInSamples',
      reason: 'existing_or_invalid_count_protected', before: test.sizeInSamples, proposed: size, sourceRows: [row.row] });
    else if (size === null && !empty(row.size_raw) && empty(test.sizeDescription)) put('sizeDescription', String(row.size_raw));
    if (typeof row.source_examples_text === 'string' && row.source_examples_text.trim()) {
      if (Array.isArray(test.examples) && !test.examples.length) {
        const example = sourceExample(row.source_examples_text, row.row);
        put('examples', [example.value]); exampleModes.push(example.mode);
      } else preserved.push({ kind: 'test', id: test.id, field: 'examples', reason: 'existing_examples_preserved', sourceRows: [row.row] });
    }
    add('test', test, before, after, [row.row], { suiteId: test.suiteId, exampleModes,
      ...(parenthetical ? { nameMatch: 'exact_parenthetical_alias_in_exact_suite' } : {}),
      lockCheck: 'Apply requires current management lock metadata; missing-documentation fills are allowed on locked Tests.' });
  }
  const suite = suiteById.get(deepAnalyze.suiteId);
  if (suite) {
    const sourceRows = rows.filter(row => deepAnalyze.sourceRows.includes(row.row));
    if (sourceRows.length !== 5 || sourceRows.some(row => row.dataset_or_benchmark_description?.trim() !== deepAnalyze.description
      || normalize(row.suite_name) !== 'deepanalyze')) throw Error('DeepAnalyze five-row description consensus changed');
    const before = {}, after = {};
    const put = (field, value) => { before[field] = suite[field] ?? null; after[field] = value; };
    if (suite.name === deepAnalyze.oldName) put('name', deepAnalyze.name);
    else if (suite.name !== deepAnalyze.name) blocked.push({ kind: 'suite', id: suite.id, field: 'name', reason: 'unexpected_existing_suite_name' });
    for (const field of ['description', 'descriptionEn']) {
      if (empty(suite[field])) put(field, deepAnalyze[field]);
      else preserved.push({ kind: 'suite', id: suite.id, field, reason: 'existing_description_preserved' });
    }
    add('suite', suite, before, after, deepAnalyze.sourceRows, { englishProvenance: deepAnalyze.englishProvenance });
  }
  return { policy: 'q4-missing-documentation-v1', sourceSha256: SOURCE_SHA256,
    summary: { matchedTests: tests.length - blocked.filter(item => item.kind === 'test' && !item.field).length,
      testOperations: operations.filter(op => op.kind === 'test').length, suiteOperations: operations.filter(op => op.kind === 'suite').length,
      fields: Object.fromEntries(['sizeInSamples', 'sizeDescription', 'examples', 'description', 'descriptionEn', 'name'].map(field => [field, operations.filter(op => Object.hasOwn(op.after, field)).length])),
      parsedExamples: operations.filter(op => op.exampleModes?.includes('explicit_pair')).length,
      referenceExamples: operations.filter(op => op.exampleModes?.includes('verbatim_reference')).length },
    operations, blocked, preserved };
}

const pick = (row, fields) => Object.fromEntries(fields.filter(field => Object.hasOwn(row, field)).map(field => [field, row[field]]));
function compactSource(source) {
  if (!Array.isArray(source.source_rows)) throw Error('Unexpected Q4 source rows');
  return { summary: { source_sha256: source.summary?.source_sha256 }, source_rows: source.source_rows
    .filter(row => row.effective_test_name).map(row => pick(row, ['row', 'effective_test_name', 'suite_name', 'size_raw', 'source_examples_text',
      ...(deepAnalyze.sourceRows.includes(row.row) ? ['dataset_or_benchmark_description'] : [])])) };
}
function compactInventory({ tests, suites }) {
  return { tests: tests.map(row => pick(row, ['id', 'name', 'nameEn', 'suiteId', 'sizeInSamples', 'sizeDescription', 'examples'])),
    suites: suites.map(row => pick(row, ['id', 'name', 'nameEn', 'description', 'descriptionEn'])) };
}

function assertOperation(operation, current) {
  if (!uuid.test(operation.id) || current.id !== operation.id) throw Error('Entity UUID changed');
  const allowed = operation.kind === 'test' ? ['sizeInSamples', 'sizeDescription', 'examples'] : ['name', 'description', 'descriptionEn'];
  if (operation.path !== `/${operation.kind === 'test' ? 'benchmark-tests' : 'benchmarks'}/${operation.id}`
    || operation.method !== 'PATCH' || !Object.keys(operation.after).length || Object.keys(operation.after).some(field => !allowed.includes(field))
    || !isDeepStrictEqual(Object.keys(operation.before).sort(), Object.keys(operation.after).sort())) throw Error('Unsafe operation fields or path');
  if (operation.kind === 'test') {
    if (typeof current.specificationLocked !== 'boolean' || current.suiteId !== operation.suiteId) throw Error('Missing management lock metadata or changed Suite UUID');
    if (Object.hasOwn(operation.after, 'sizeInSamples') && !(current.sizeInSamples === 0 && positiveInteger(operation.after.sizeInSamples))) throw Error('Only 0 to positive count fill is permitted');
    if (Object.hasOwn(operation.after, 'examples') && !(Array.isArray(current.examples) && current.examples.length === 0
      && Array.isArray(operation.after.examples) && operation.after.examples.length > 0
      && operation.after.examples.every(example => example && typeof example.input === 'string' && example.input.trim()
        && typeof example.output === 'string' && typeof example.explanation === 'string'
        && Object.keys(example).every(key => ['input', 'output', 'explanation'].includes(key))))) throw Error('Only empty examples to validated reference examples fill is permitted');
    if (Object.hasOwn(operation.after, 'sizeDescription') && !(empty(current.sizeDescription) && typeof operation.after.sizeDescription === 'string' && operation.after.sizeDescription.trim())) throw Error('Existing size description is preserved');
  } else if (operation.id !== deepAnalyze.suiteId) throw Error('Only the reviewed DeepAnalyze Suite may be updated');
  for (const [field, expected] of Object.entries(operation.before)) if (!isDeepStrictEqual(current[field] ?? null, expected)) throw Error(`Concurrent change: ${operation.path} ${field}`);
}

module.exports = { planQ4Import, assertOperation, sourceExample, integerSize, compactSource, compactInventory, SOURCE_SHA256, deepAnalyze };
