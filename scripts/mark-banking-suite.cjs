// One-time editorial marking through Catalog API; never moves Tests or writes owner data.
const fs = require('node:fs');
const { resolve } = require('node:path');
const { isDeepStrictEqual } = require('node:util');

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function main() {
  const args = process.argv.slice(2);
  const suiteOption = args.indexOf('--suite');
  const suiteId = suiteOption >= 0 ? args[suiteOption + 1]?.toLowerCase() : undefined;
  if (suiteOption >= 0) args.splice(suiteOption, 2);
  if (!suiteId || !uuid.test(suiteId) || args.length > 1 || args.some(arg => !['--dry-run', '--apply'].includes(arg))) {
    throw Error('Usage: node scripts/mark-banking-suite.cjs --suite <approved-suite-uuid> [--dry-run|--apply]');
  }
  const apply = args.includes('--apply');
  const base = new URL(process.env.CATALOG_QA_URL || 'https://benchmark-catalog.dev.sberdevices.ru/api');
  if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password || base.search || base.hash
    || base.pathname !== '/api' || !['localhost', '127.0.0.1', 'benchmark-catalog.dev.sberdevices.ru'].includes(base.hostname)
    || (base.hostname === 'benchmark-catalog.dev.sberdevices.ru' && base.protocol !== 'https:')) {
    throw Error('CATALOG_QA_URL must be the DEV or loopback /api URL');
  }
  const cookie = process.env.CATALOG_QA_COOKIE;
  if (!cookie) throw Error('CATALOG_QA_COOKIE with an administrator session is required');
  const origin = process.env.CATALOG_QA_ORIGIN || base.origin;
  const output = resolve(process.env.CATALOG_QA_REPORT || 'banking-suite-marking.json');
  if (fs.existsSync(output)) throw Error('Report already exists; choose a new CATALOG_QA_REPORT');
  const report = { base: base.href, createdAt: new Date().toISOString(), suiteId, apply, before: null, plan: null, completed: [], after: null };
  let firstSave = true;
  const save = () => {
    fs.writeFileSync(output, JSON.stringify(report, null, 2) + '\n', { mode: 0o600, flag: firstSave ? 'wx' : 'w' });
    firstSave = false;
  };
  async function request(path, method = 'GET', body) {
    const response = await fetch(`${base.href}${path}`, {
      method, redirect: 'error', signal: AbortSignal.timeout(20_000),
      headers: { 'Content-Type': 'application/json', Cookie: cookie, Origin: origin },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!response.ok) throw Error(`${method} ${path}: HTTP ${response.status}; inspect the saved snapshot and current state before retrying`);
    return response.json();
  }
  async function inventory() {
    const tests = [], seen = new Set();
    let expectedTotal;
    for (let page = 1;; page++) {
      const result = await request(`/benchmark-tests/management?suiteIds=${suiteId}&page=${page}&limit=100&sortColumn=name&sortDirection=ASC`);
      if (!Array.isArray(result.data) || !Number.isInteger(result.total) || result.total < 0
        || (expectedTotal !== undefined && expectedTotal !== result.total)) throw Error('Invalid or changing Test inventory; repeat dry-run');
      expectedTotal = result.total;
      for (const test of result.data) {
        if (!uuid.test(test.id ?? '') || test.suiteId !== suiteId || seen.has(test.id)) throw Error('Foreign or repeated Test in suite inventory; no further writes');
        seen.add(test.id);
        tests.push(test);
      }
      if (tests.length > expectedTotal || (!result.data.length && tests.length < expectedTotal)) throw Error('Incomplete Test inventory; repeat dry-run');
      if (tests.length === expectedTotal) return tests;
    }
  }
  const profile = await request('/users/profile');
  if (!['ADMIN', 'SUPERUSER'].includes(profile.role)) throw Error('An administrator session is required');
  const suite = await request(`/benchmarks/${suiteId}`);
  if (suite.id !== suiteId) throw Error('Suite identity mismatch');
  const tests = await inventory();
  report.before = { suite, tests };
  const blocked = tests.filter(test => typeof test.isBanking !== 'boolean' || !test.catalogEntry)
    .map(test => ({ id: test.id, reason: 'Missing classification metadata or CatalogEntry; deploy the new API or inspect this Test first' }));
  report.plan = { blocked, mark: tests.filter(test => test.isBanking === false).map(test => test.id), alreadyMarked: tests.filter(test => test.isBanking === true).map(test => test.id) };
  save();
  console.log(`${apply ? 'Apply' : 'Dry run'}: suite ${suiteId}, ${tests.length} Tests, ${report.plan.mark.length} to mark, ${blocked.length} blocked. Snapshot: ${output}`);
  if (!apply) return;
  if (blocked.length) throw Error('Plan contains blocked Tests; no writes were sent');
  const signature = rows => rows.map(test => [test.id, test.isBanking]).sort((a, b) => a[0].localeCompare(b[0]));
  if (!isDeepStrictEqual(signature(tests), signature(await inventory()))) throw Error('Suite membership or classification changed; repeat dry-run');
  for (const id of report.plan.mark) {
    const path = `/benchmark-tests/management/${id}`;
    const current = await request(path);
    if (current.id !== id || current.suiteId !== suiteId || typeof current.isBanking !== 'boolean') throw Error(`Concurrent Test change: ${id}`);
    if (current.isBanking) continue;
    const entry = { id, status: 'pending' };
    report.completed.push(entry);
    save();
    const updated = await request(`/catalog/entries/${id}/classification`, 'PATCH', { isBanking: true });
    entry.status = 'written';
    save();
    const readback = await request(path);
    if (!isDeepStrictEqual(updated, { ...current, isBanking: true }) || !isDeepStrictEqual(readback, updated)) {
      throw Error(`Classification readback mismatch: ${id}; inspect the saved snapshot`);
    }
    entry.status = 'verified';
    save();
  }
  report.after = await inventory();
  save();
  if (!isDeepStrictEqual(signature(report.after), signature(tests.map(test => ({ ...test, isBanking: true }))))) {
    throw Error('Final suite inventory changed or contains unmarked Tests; inspect before retrying');
  }
  console.log('Verified: every inventoried Test is marked; suite membership and Test material were preserved.');
}

if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { main };
