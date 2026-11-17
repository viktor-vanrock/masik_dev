'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { planQ4Import, sourceExample, integerSize, assertOperation, compactSource, compactInventory, SOURCE_SHA256, deepAnalyze } = require('./lib/q4-catalog-import.cjs');
const { main } = require('./import-q4-catalog.cjs');
const testId = '11111111-1111-4111-8111-111111111111', suiteId = '22222222-2222-4222-8222-222222222222';
const clone = value => JSON.parse(JSON.stringify(value));
function fixture() {
  return { source: { summary: { source_sha256: SOURCE_SHA256 }, source_rows: [{ row: 2, effective_test_name: 'τ²-Bench', suite_name: 'Test Suite', size_raw: '1 234', source_examples_text: 'Reference without an answer' }] },
    tests: [{ id: testId, suiteId, name: 'τ²-Bench', nameEn: 'τ²-Bench', sizeInSamples: 0, sizeDescription: null, examples: [],
      specificationLocked: true, metrics: [{ id: 'metric', name: 'measured metric' }], scores: [{ metricId: 'metric', value: 0.9 }], taskDescription: 'Measured task', datasetSubsamples: [{ id: 'unchanged' }] }],
    suites: [{ id: suiteId, name: 'Test Suite', nameEn: 'Test Suite' }] };
}

test('only positive, strictly integer numeric cells become counts; textual sizes remain descriptions', () => {
  for (const value of [1234, '1 234', '1 234']) assert.equal(integerSize(value), 1234);
  for (const value of ['500 908 заказов (полный набор)', '1 351 — одиночный вызов', '1.5', 0, -1, true, Infinity, Number.MAX_SAFE_INTEGER + 1]) assert.equal(integerSize(value), null);
  const input = fixture(); input.source.source_rows[0].size_raw = '500 908 заказов (полный набор)';
  assert.deepEqual(planQ4Import(input).operations[0].after.sizeDescription, '500 908 заказов (полный набор)');
  assert.equal(planQ4Import(input).operations[0].after.sizeInSamples, undefined);
});

test('strict Input/Output pairs preserve supplied answer; missing, repeated or mixed labels remain verbatim with empty output', () => {
  assert.deepEqual(sourceExample('Input: Q\nOutput: A', 5).value, { input: 'Q', output: 'A', explanation: 'Источник: Каталог Q4, строка 5.' });
  assert.equal(sourceExample('Вопрос:\nQ\nПравильный ответ:\nB', 5).value.output, 'B');
  const ambiguous = ['Input: Q\nOutput:', 'Input: Q\nOutput: A\nInput: Q2\nOutput: A2',
    'Input: Q\nOutput: flawed initial answer\nInstruction: Find the errors\nCorrected answer elsewhere',
    'Question: Q\nchain_of_thought: reasoning\nAnswer: A', 'Source prose. Ответ: unclear scope', 'Dataset description without an answer'];
  for (const text of ambiguous) {
    const result = sourceExample(text, 7);
    assert.equal(result.mode, 'verbatim_reference'); assert.equal(result.value.input, text); assert.equal(result.value.output, '');
    assert.match(result.value.explanation, /Каталог Q4, строка 7/);
  }
});

test('matches Unicode and exact existing UUIDs, fills once, preserves existing documentation and task text', () => {
  const input = fixture(), before = clone(input);
  const plan = planQ4Import(input);
  assert.equal(plan.operations.length, 1); assert.equal(plan.operations[0].id, testId);
  assert.equal(plan.operations[0].after.sizeInSamples, 1234); assert.equal(plan.operations[0].after.examples[0].output, '');
  assert.equal(plan.operations[0].after.taskDescription, undefined); assert.deepEqual(input, before);
  Object.assign(input.tests[0], { sizeInSamples: 4, examples: [{ input: 'Existing', output: 'Existing answer' }] });
  const protectedPlan = planQ4Import(input);
  assert.equal(protectedPlan.operations.length, 0); assert.equal(protectedPlan.blocked[0].reason, 'existing_or_invalid_count_protected');
  assert.equal(protectedPlan.preserved[0].reason, 'existing_examples_preserved');
});

test('rejects ambiguous versions, generic substring matches, wrong source, duplicate UUIDs and changed DeepAnalyze consensus', () => {
  const input = fixture(); input.source.source_rows.push({ ...input.source.source_rows[0], row: 3 });
  assert.equal(planQ4Import(input).operations.length, 0); assert.equal(planQ4Import(input).blocked[0].reason, 'ambiguous_name_or_version');
  input.tests[0].name = input.tests[0].nameEn = 'Bench';
  assert.equal(planQ4Import(input).blocked[0].reason, 'unmatched_name_or_version');
  input.source.summary.source_sha256 = 'wrong'; assert.throws(() => planQ4Import(input), /source/);
  const duplicate = fixture(); duplicate.tests.push(duplicate.tests[0]); assert.throws(() => planQ4Import(duplicate), /duplicate Test/);
  const deep = fixture(); deep.suites.push({ id: deepAnalyze.suiteId, name: deepAnalyze.oldName });
  assert.throws(() => planQ4Import(deep), /five-row/);
});

test('accepts only exact parenthetical aliases within the exact current Suite, without stripping versions or base names', () => {
  const input = fixture();
  Object.assign(input.tests[0], { name: 'Загадки', nameEn: 'Riddles' });
  Object.assign(input.suites[0], { name: 'MERA Text 2.0', nameEn: 'MERA Text 2.0' });
  Object.assign(input.source.source_rows[0], { effective_test_name: 'Riddles (Загадки)', suite_name: 'MERA Text 2.0' });
  assert.equal(planQ4Import(input).operations[0]?.id, testId);
  const original = clone(input);
  input.suites[0].name = input.suites[0].nameEn = 'MERA Text 1.0';
  assert.equal(planQ4Import(input).operations.length, 0);
  const ambiguous = clone(original); ambiguous.source.source_rows.push({ ...ambiguous.source.source_rows[0], row: 3 });
  assert.equal(planQ4Import(ambiguous).operations.length, 0);
  for (const [name, sourceName] of [['OSWorld-Verified', 'OSWorld-Verified (2025)'], ['CATArena', 'CATArena v1'],
    ['Math500 — pilot migration', 'Math500'], ['MTEB', 'MTEB (eng, v2)'], ['Загад', 'Riddles (Загадки)']]) {
    const version = clone(original); version.tests[0].name = version.tests[0].nameEn = name;
    version.source.source_rows[0].effective_test_name = sourceName;
    assert.equal(planQ4Import(version).operations.length, 0, `${name} must not match ${sourceName}`);
  }
});

test('DeepAnalyze requires all five identical source descriptions, fills RU and literal EN without replacing existing EN or Test tasks', () => {
  const input = fixture(); input.suites.push({ id: deepAnalyze.suiteId, name: deepAnalyze.oldName, description: null, descriptionEn: 'Existing approved EN' });
  input.source.source_rows.push(...deepAnalyze.sourceRows.map(row => ({ row, effective_test_name: `Deep test ${row}`, suite_name: 'DeepAnalyze', dataset_or_benchmark_description: deepAnalyze.description })));
  const operation = planQ4Import(input).operations.find(op => op.kind === 'suite');
  assert.equal(operation.after.description, deepAnalyze.description); assert.equal(operation.after.name, deepAnalyze.name);
  assert.equal(operation.after.descriptionEn, undefined); assert.deepEqual(operation.sourceRows, [261, 262, 263, 264, 265]);
  input.suites[1].descriptionEn = null;
  assert.equal(planQ4Import(input).operations.find(op => op.kind === 'suite').after.descriptionEn, deepAnalyze.descriptionEn);
});

test('preflight refuses absent lock metadata, changed values/Suite, existing documentation and unreviewed fields', () => {
  const input = fixture(), op = planQ4Import(input).operations[0];
  assert.doesNotThrow(() => assertOperation(op, input.tests[0]));
  for (const patch of [{ specificationLocked: undefined }, { sizeInSamples: 1 }, { examples: [{ input: 'Existing', output: '' }] }, { suiteId: testId }]) {
    assert.throws(() => assertOperation(op, { ...input.tests[0], ...patch }));
  }
  assert.throws(() => assertOperation({ ...op, after: { ...op.after, taskDescription: 'Changed' } }, input.tests[0]), /Unsafe/);
});

async function operatorScenario(mode) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'q4-import-test-'));
  const input = fixture(), reviewed = { format: 'q4-catalog-import-v1', apply: false, source: input.source,
    inventory: { tests: input.tests, suites: input.suites }, plan: planQ4Import(input) };
  const planFile = path.join(directory, 'plan.json'), receiptFile = path.join(directory, 'receipt.json');
  fs.writeFileSync(planFile, JSON.stringify(reviewed));
  const previous = { fetch: global.fetch, env: { ...process.env } }, writes = [];
  const current = clone(input.tests[0]);
  Object.assign(process.env, { CATALOG_QA_URL: 'http://127.0.0.1:3000/api', CATALOG_QA_COOKIE: 'secret-test-cookie', CATALOG_QA_ORIGIN: 'http://127.0.0.1:3000' });
  if (mode === 'edited') { reviewed.plan.operations[0].after.sizeInSamples = 999; fs.writeFileSync(planFile, JSON.stringify(reviewed)); }
  if (mode === 'old-api') delete current.specificationLocked;
  if (mode === 'changed') current.examples = [{ input: 'Concurrent', output: '' }];
  global.fetch = async (url, init) => {
    assert.equal(init.redirect, 'error');
    const pathname = new URL(url).pathname;
    if (init.method === 'PATCH') {
      writes.push(JSON.parse(init.body));
      assert.equal(JSON.parse(fs.readFileSync(receiptFile)).completed[0].status, 'pending');
      Object.assign(current, JSON.parse(init.body));
      if (mode === 'lost') throw Error('Connection lost');
      if (mode === 'history-changed') current.scores[0].value = 0;
      return Response.json({ operationId: 'operation', aggregateId: testId }, { status: 202 });
    }
    if (pathname === '/api/users/profile') return Response.json({ role: 'ADMIN' });
    if (pathname === '/api/benchmark-operations/operation') return Response.json({ status: mode === 'rejected' ? 'rejected' : 'applied', reasonCode: 'TEST_SPECIFICATION_LOCKED' });
    if (pathname === `/api/benchmark-tests/management/${testId}`) return Response.json(current);
    throw Error(`Unexpected route ${pathname}`);
  };
  try {
    const action = () => main(['--apply', '--plan', planFile, '--report', receiptFile]);
    if (mode === 'success') await action(); else await assert.rejects(action());
    const report = JSON.parse(fs.readFileSync(receiptFile));
    assert.equal(JSON.stringify(report).includes('secret-test-cookie'), false);
    assert.equal(fs.statSync(receiptFile).mode & 0o777, 0o600);
    return { report, writes };
  } finally {
    global.fetch = previous.fetch;
    for (const key of ['CATALOG_QA_URL', 'CATALOG_QA_COOKIE', 'CATALOG_QA_ORIGIN']) {
      if (previous.env[key] === undefined) delete process.env[key]; else process.env[key] = previous.env[key];
    }
    fs.rmSync(directory, { recursive: true });
  }
}

test('operator requires the reviewed offline plan, checks every target, journals before mutation and verifies owner receipt and unchanged history', async () => {
  const success = await operatorScenario('success'); assert.equal(success.writes.length, 1); assert.equal(success.report.completed[0].status, 'verified');
  for (const mode of ['edited', 'old-api', 'changed']) { const result = await operatorScenario(mode); assert.equal(result.writes.length, 0); }
  const lost = await operatorScenario('lost'); assert.equal(lost.report.completed[0].status, 'pending'); assert.match(lost.report.error, /outcome is unknown/);
  const rejected = await operatorScenario('rejected'); assert.equal(rejected.report.completed[0].status, 'rejected');
  const changed = await operatorScenario('history-changed'); assert.match(changed.report.error, /scores/);
});

test('dry-run evidence keeps only used source/inventory fields while apply journals retain full live snapshots', () => {
  const input = fixture(); input.source.source_rows[0].source_fields = { largeUnused: 'data' };
  input.source.source_rows[0].dataset_or_benchmark_description = 'Not used outside DeepAnalyze';
  const source = compactSource(input.source), inventory = compactInventory(input);
  assert.deepEqual(Object.keys(source.summary), ['source_sha256']);
  assert.equal(source.source_rows[0].source_fields, undefined);
  assert.equal(source.source_rows[0].dataset_or_benchmark_description, undefined);
  assert.equal(inventory.tests[0].scores, undefined); assert.equal(inventory.tests[0].datasetSubsamples, undefined);
  assert.deepEqual(planQ4Import({ source, ...inventory }), planQ4Import(input));
});

test('offline dry run requires no credentials or network and refuses overwriting an earlier report', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'q4-dry-test-')), input = fixture(), previousFetch = global.fetch;
  for (const [name, value] of Object.entries({ source: input.source, tests: input.tests, suites: input.suites })) fs.writeFileSync(path.join(directory, `${name}.json`), JSON.stringify(value));
  const output = path.join(directory, 'plan.json'), args = ['--source', path.join(directory, 'source.json'), '--tests', path.join(directory, 'tests.json'), '--suites', path.join(directory, 'suites.json'), '--report', output];
  global.fetch = () => { throw Error('Offline dry run must not access the network'); };
  try { const result = await main(args); assert.equal(result.apply, false); assert.equal(result.plan.operations.length, 1); await assert.rejects(() => main(args), /EEXIST/); }
  finally { global.fetch = previousFetch; fs.rmSync(directory, { recursive: true }); }
});
