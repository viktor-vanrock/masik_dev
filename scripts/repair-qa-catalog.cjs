// Uses the owning APIs and waits for Kafka receipts; never writes projection tables.
const fs = require('node:fs');
const { resolve } = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const { planCatalogFixes } = require('./lib/qa-catalog-fixes.cjs');

async function main() {
  const args = process.argv.slice(2);
  if (args.length > 1 || args.some(arg => !['--dry-run', '--apply'].includes(arg))) throw Error('Usage: node scripts/repair-qa-catalog.cjs [--dry-run|--apply]');
  const apply = args.includes('--apply');
  const base = new URL(process.env.CATALOG_QA_URL || 'https://benchmark-catalog.dev.sberdevices.ru/api');
  if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password || base.search || base.hash
    || base.pathname !== '/api' || !['localhost', '127.0.0.1', 'benchmark-catalog.dev.sberdevices.ru'].includes(base.hostname)
    || (base.hostname === 'benchmark-catalog.dev.sberdevices.ru' && base.protocol !== 'https:')) throw Error('CATALOG_QA_URL must be the DEV or loopback /api URL');
  const origin = process.env.CATALOG_QA_ORIGIN || base.origin;
  const cookie = process.env.CATALOG_QA_COOKIE;
  if (!cookie) throw Error('CATALOG_QA_COOKIE with an authorized administrator session is required; never put it in a report or Git');
  const output = resolve(process.env.CATALOG_QA_REPORT || 'qa-catalog-repair.json');
  if (fs.existsSync(output)) throw Error('Report already exists; choose a new CATALOG_QA_REPORT to preserve the previous snapshot');
  const report = { base: base.href, createdAt: new Date().toISOString(), apply, before: null, plan: null, completed: [] };
  const save = () => fs.writeFileSync(output, JSON.stringify(report, null, 2) + '\n', { mode: 0o600 });
  async function request(path, method = 'GET', body) {
    const response = await fetch(`${base.href}${path}`, {
      method, redirect: 'error', signal: AbortSignal.timeout(20_000),
      headers: { 'Content-Type': 'application/json', Cookie: cookie, Origin: origin },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!response.ok) throw Error(`${method} ${path}: HTTP ${response.status}; inspect access, lock and operation status before retrying`);
    return response.status === 204 ? null : response.json();
  }
  async function list(path) {
    const rows = [];
    for (let page = 1;; page++) {
      const result = await request(`${path}?page=${page}&limit=100`);
      if (!Array.isArray(result.data) || !Number.isInteger(result.total)) throw Error(`Invalid paginated response: ${path}`);
      rows.push(...result.data);
      if (rows.length >= result.total) return rows;
      if (!result.data.length) throw Error(`Incomplete inventory: ${path}`);
    }
  }
  const profile = await request('/users/profile');
  if (!['ADMIN', 'SUPERUSER'].includes(profile.role)) throw Error('An administrator session is required');
  // DELETE of the unused duplicate is restricted to SuperUser by the API.
  const [suites, tests, domains, subdomains, macroGroups] = await Promise.all([
    list('/benchmarks'), list('/benchmark-tests/management'), list('/catalog/settings/domains/domains'),
    list('/catalog/settings/domains/subdomains'), list('/catalog/settings/taxonomy/macro-groups'),
  ]);
  report.before = { suites, tests, domains, subdomains, macroGroups };
  report.plan = planCatalogFixes(report.before);
  save();
  console.log(`${apply ? 'Apply' : 'Dry run'}: ${report.plan.operations.length} operations, ${report.plan.blocked.length} blocked. Snapshot: ${output}`);
  if (!apply) return;
  if (report.plan.blocked.length) throw Error('Plan contains blocked items; resolve them before applying this batch');
  if (report.plan.operations.some(op => op.method === 'DELETE') && profile.role !== 'SUPERUSER') throw Error('Domain merge needs a SuperUser session');
  for (const operation of report.plan.operations) {
    const readPath = operation.path.startsWith('/benchmark-tests/') ? operation.path.replace('/benchmark-tests/', '/benchmark-tests/management/') : operation.path;
    const current = await request(readPath);
    if (operation.path.startsWith('/benchmark-tests/') && current.specificationLocked !== false) {
      throw Error(`Test is locked or its lock metadata is unavailable: ${operation.path}; regenerate the plan`);
    }
    for (const [field, expected] of Object.entries(operation.before)) {
      const actual = field === 'domainIds' ? current.domains.map(domain => domain.id)
        : field === 'domainId' ? current.parentId : current[field];
      if (!isDeepStrictEqual(actual, expected)) throw Error(`Concurrent change: ${operation.path} ${field}; regenerate the plan`);
    }
    const entry = { ...operation, status: 'pending' };
    report.completed.push(entry);
    save();
    let result;
    try {
      result = await request(operation.path, operation.method, operation.after === null ? undefined : operation.after);
    } catch (error) {
      throw Error(`Mutation outcome is unknown for ${operation.path}; inspect the pending journal entry, current state and operation status before retrying. ${error.message}`);
    }
    entry.operationId = result?.operationId;
    entry.status = result?.operationId ? 'queued' : 'applied';
    save();
    if (result?.operationId) {
      const deadline = Date.now() + 60_000;
      while (entry.status === 'queued' && Date.now() < deadline) {
        const status = await request(`/benchmark-operations/${result.operationId}`);
        if (status.status === 'applied') entry.status = 'applied';
        else if (status.status === 'rejected') {
          entry.status = 'rejected';
          entry.reasonCode = status.reasonCode;
          save();
          throw Error(`Rejected operation ${result.operationId}: ${status.reasonCode}`);
        }
        else await new Promise(resolve => setTimeout(resolve, 300));
      }
      save();
      if (entry.status !== 'applied') throw Error(`Operation ${result.operationId} is pending; inspect it before resubmitting`);
    }
    if (operation.method !== 'DELETE') {
      const updated = await request(readPath);
      for (const [field, expected] of Object.entries(operation.after)) {
        const actual = field === 'domainIds' ? updated.domains.map(domain => domain.id)
          : field === 'domainId' ? updated.parentId : updated[field];
        if (!isDeepStrictEqual(actual, expected)) throw Error(`Readback mismatch: ${operation.path} ${field}`);
      }
    }
  }
  console.log('All planned operations applied and checked. Verify public catalogue/filter/search and refresh the Factory taxonomy snapshot.');
}

if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { main };
