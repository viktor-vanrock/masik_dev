const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { main } = require('./mark-banking-suite.cjs');

const suiteId = '11111111-1111-4111-8111-111111111111';
const otherSuite = '22222222-2222-4222-8222-222222222222';
const item = (index, isBanking = false) => ({ id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
  suiteId, name: `Test ${index}`, isBanking, catalogEntry: { id: `entry-${index}`, status: 'published' },
  specificationLocked: true, scores: [{ modelId: 'model', score: 0.9 }], examples: [{ input: 'Question', output: 'Answer' }] });

async function run(options = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'benchfactory-bank-marking-'));
  const output = path.join(directory, 'report.json');
  const previous = { fetch: global.fetch, argv: process.argv, env: { ...process.env } };
  const tests = structuredClone(options.tests || [item(1), item(2, true), { ...item(3), suiteId: otherSuite }]);
  const before = structuredClone(tests), writes = [], requests = [];
  let inventories = 0;
  process.argv = ['node', 'mark-banking-suite.cjs', '--suite', suiteId, options.apply ? '--apply' : '--dry-run'];
  Object.assign(process.env, { CATALOG_QA_URL: 'http://127.0.0.1:3190/api', CATALOG_QA_COOKIE: 'private-test-session', CATALOG_QA_REPORT: output });
  global.fetch = async (input, init) => {
    const url = new URL(input), pathname = url.pathname.replace('/api', '');
    assert.equal(init.redirect, 'error');
    assert.equal(init.headers.Cookie, 'private-test-session');
    assert.equal(init.headers.Origin, 'http://127.0.0.1:3190');
    requests.push([init.method, pathname, url.searchParams.get('page')]);
    if (pathname === '/users/profile') return Response.json({ role: options.role || 'ADMIN' });
    if (pathname === `/benchmarks/${suiteId}`) return Response.json({ id: suiteId, name: 'Approved existing suite' });
    if (pathname === '/benchmark-tests/management') {
      assert.equal(url.searchParams.get('suiteIds'), suiteId);
      const page = Number(url.searchParams.get('page'));
      if (page === 1) inventories++;
      if (options.membershipChange && inventories === 2 && page === 1) tests.push(item(9));
      const selected = tests.filter(test => test.suiteId === suiteId);
      const data = selected.slice((page - 1) * 100, page * 100);
      return Response.json({ data, total: selected.length });
    }
    const current = tests.find(test => pathname.includes(test.id));
    assert.ok(current, `Unexpected API route: ${pathname}`);
    if (init.method === 'PATCH') {
      assert.equal(pathname, `/catalog/entries/${current.id}/classification`);
      assert.deepEqual(JSON.parse(init.body), { isBanking: true });
      writes.push(current.id);
      current.isBanking = true;
      if (options.corruptMaterial) current.examples = [];
    } else assert.equal(pathname, `/benchmark-tests/management/${current.id}`);
    return Response.json(current);
  };
  try {
    if (options.error) await assert.rejects(main(), options.error);
    else await main();
    const report = fs.existsSync(output) ? JSON.parse(fs.readFileSync(output, 'utf8')) : null;
    if (report) {
      assert.equal(fs.statSync(output).mode & 0o777, 0o600);
      assert.equal(JSON.stringify(report).includes('private-test-session'), false);
    }
    return { before, tests, writes, requests, report };
  } finally {
    global.fetch = previous.fetch;
    process.argv = previous.argv;
    for (const key of ['CATALOG_QA_URL', 'CATALOG_QA_COOKIE', 'CATALOG_QA_REPORT']) {
      if (previous.env[key] === undefined) delete process.env[key]; else process.env[key] = previous.env[key];
    }
    fs.rmSync(directory, { recursive: true });
  }
}

test('dry-run snapshots the complete paginated approved suite, preserving every Test and sending no mutations', async () => {
  const result = await run({ tests: Array.from({ length: 101 }, (_, i) => item(i + 1)) });
  assert.equal(result.report.before.tests.length, 101);
  assert.equal(result.report.plan.mark.length, 101);
  assert.equal(result.requests.filter(row => row[1] === '/benchmark-tests/management').length, 2);
  assert.deepEqual(result.tests, result.before);
  assert.deepEqual(result.writes, []);
});

test('apply marks only unmarked members through classification API, including frozen Tests, and preserves results and suite IDs', async () => {
  const result = await run({ apply: true });
  assert.deepEqual(result.writes, [item(1).id]);
  assert.deepEqual(result.tests, result.before.map(test => test.suiteId === suiteId ? { ...test, isBanking: true } : test));
  assert.deepEqual(result.report.completed, [{ id: item(1).id, status: 'verified' }]);
  assert.equal(result.report.after.length, 2);
});

test('already marked suite is an idempotent no-op', async () => {
  const result = await run({ apply: true, tests: [item(1, true)] });
  assert.deepEqual(result.writes, []);
  assert.deepEqual(result.report.plan.mark, []);
});

test('blocks the whole batch for an old API or missing CatalogEntry before touching an earlier valid Test', async () => {
  const missingFlag = item(2);
  delete missingFlag.isBanking;
  for (const blocked of [missingFlag, { ...item(2), catalogEntry: null }]) {
    const result = await run({ apply: true, tests: [item(1), blocked], error: /Plan contains blocked Tests/ });
    assert.equal(result.report.plan.blocked.length, 1);
    assert.deepEqual(result.writes, []);
  }
});

test('changed membership during preflight stops before the first write', async () => {
  const result = await run({ apply: true, membershipChange: true, error: /membership or classification changed/ });
  assert.deepEqual(result.writes, []);
});

test('readback protects Test material and preserves a written journal entry for investigation', async () => {
  const result = await run({ apply: true, corruptMaterial: true, error: /readback mismatch/ });
  assert.equal(result.writes.length, 1);
  assert.deepEqual(result.report.completed, [{ id: item(1).id, status: 'written' }]);
});

test('an ordinary session cannot start classification or inventory access', async () => {
  const result = await run({ apply: true, role: 'USER', error: /administrator session/ });
  assert.deepEqual(result.writes, []);
  assert.equal(result.requests.length, 1);
});
