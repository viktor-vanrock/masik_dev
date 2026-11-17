const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { main } = require('./repair-qa-catalog.cjs');

async function run(apply, rejected = false, lockFixture = null, lostResponse = false) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'benchfactory-catalog-repair-'));
  const output = path.join(directory, 'report.json');
  const previous = { fetch: global.fetch, argv: process.argv, env: { ...process.env } };
  const suite = { id: 'suite', name: 'Часть батареи бенчмарков DeepAnalyze, тестирующая Data Science навыки' };
  const tests = lockFixture ? [{ id: 'locked-test', domains: [], scores: [],
    abilityTags: ['Apply integrated physical', 'causal and social commonsense'],
    ...(lockFixture === 'locked' ? { specificationLocked: true } : {}) }] : [];
  const writes = [];
  let receiptCount = 0;
  process.argv = ['node', 'repair-qa-catalog.cjs', apply ? '--apply' : '--dry-run'];
  Object.assign(process.env, { CATALOG_QA_URL: 'http://127.0.0.1:3000/api', CATALOG_QA_COOKIE: 'isolated-test-only', CATALOG_QA_REPORT: output });
  global.fetch = async (input, init) => {
    const url = new URL(input);
    const pathname = url.pathname.replace('/api', '');
    assert.equal(init.redirect, 'error');
    if (init.method !== 'GET') {
      writes.push({ pathname, method: init.method, body: JSON.parse(init.body) });
      Object.assign(suite, JSON.parse(init.body));
      if (lostResponse) {
        const pending = JSON.parse(fs.readFileSync(output, 'utf8')).completed;
        assert.equal(pending.length, 1);
        assert.equal(pending[0].status, 'pending');
        throw new TypeError('Network response lost after accepting the command');
      }
      return Response.json({ operationId: 'operation', aggregateId: suite.id }, { status: 202 });
    }
    if (pathname === '/users/profile') return Response.json({ role: 'SUPERUSER' });
    if (pathname === '/benchmarks/suite') return Response.json(suite);
    if (pathname === '/benchmark-operations/operation') {
      receiptCount++;
      return Response.json({ status: rejected ? 'rejected' : 'applied', reasonCode: 'version_conflict' });
    }
    const data = pathname === '/benchmarks' ? [suite] : pathname === '/benchmark-tests/management' ? tests : [];
    return Response.json({ data, total: data.length });
  };
  try {
    if (lostResponse) await assert.rejects(main(), /Mutation outcome is unknown.*operation status before retrying/);
    else if (lockFixture && apply) await assert.rejects(main(), /Plan contains blocked items/);
    else if (rejected) await assert.rejects(main(), /Rejected operation operation: version_conflict/);
    else await main();
    return { writes, receiptCount, report: JSON.parse(fs.readFileSync(output, 'utf8')) };
  } finally {
    global.fetch = previous.fetch;
    process.argv = previous.argv;
    for (const key of ['CATALOG_QA_URL', 'CATALOG_QA_COOKIE', 'CATALOG_QA_REPORT']) {
      if (previous.env[key] === undefined) delete process.env[key]; else process.env[key] = previous.env[key];
    }
    fs.rmSync(directory, { recursive: true });
  }
}

test('dry run snapshots the exact inventory and sends no mutations or credentials to the report', async () => {
  const result = await run(false);
  assert.deepEqual(result.writes, []);
  assert.equal(result.report.plan.operations.length, 1);
  assert.equal(JSON.stringify(result.report).includes('isolated-test-only'), false);
});

test('apply waits for a queued Kafka command before accepting readback', async () => {
  const result = await run(true);
  assert.deepEqual(result.writes, [{ pathname: '/benchmarks/suite', method: 'PATCH', body: { name: 'DeepAnalyze: Data Science' } }]);
  assert.equal(result.receiptCount, 1);
  assert.equal(result.report.completed[0].status, 'applied');
});

test('a rejected remote command stops the batch and preserves its operation receipt', async () => {
  const result = await run(true, true);
  assert.equal(result.writes.length, 1);
  assert.equal(result.report.completed[0].operationId, 'operation');
  assert.equal(result.report.completed[0].status, 'rejected');
  assert.equal(result.report.completed[0].reasonCode, 'version_conflict');
});

test('journals the mutation before sending and preserves an uncertain outcome when its response is lost', async () => {
  const result = await run(true, false, null, true);
  assert.equal(result.writes.length, 1);
  assert.equal(result.receiptCount, 0);
  assert.equal(result.report.completed[0].status, 'pending');
  assert.equal(result.report.completed[0].path, '/benchmarks/suite');
  assert.equal(result.report.completed[0].operationId, undefined);
});

test('apply refuses the whole batch before any write when a later Test is locked or the API lacks lock metadata', async () => {
  for (const fixture of ['locked', 'old-api']) {
    const result = await run(true, false, fixture);
    assert.equal(result.report.plan.operations.length, 1);
    assert.equal(result.report.plan.blocked.length, 1);
    assert.deepEqual(result.writes, []);
    assert.deepEqual(result.report.completed, []);
  }
});
