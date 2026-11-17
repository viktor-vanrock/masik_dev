'use strict';
// Offline review first. Apply uses owning APIs and Kafka receipts, never database writes.
const fs = require('node:fs');
const { resolve } = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const { planQ4Import, assertOperation, compactSource, compactInventory } = require('./lib/q4-catalog-import.cjs');

function argumentsFor(args) {
  const options = {};
  for (let index = 0; index < args.length; index++) {
    const key = args[index];
    if (key === '--apply' || key === '--dry-run') { if (options.mode) throw Error('Choose one mode'); options.mode = key; continue; }
    if (!['--source', '--tests', '--suites', '--plan', '--report'].includes(key) || !args[index + 1] || args[index + 1].startsWith('--') || options[key]) throw Error('Invalid arguments; see docs/q4-catalog-import.md');
    options[key] = args[++index];
  }
  if (!options['--report']) throw Error('--report is required; an existing report is never overwritten');
  if (options.mode === '--apply') {
    if (!options['--plan'] || options['--source'] || options['--tests'] || options['--suites']) throw Error('Apply requires only --plan REVIEWED_DRY_RUN --report NEW_RECEIPT');
  } else if (!options['--source'] || !options['--tests'] || !options['--suites'] || options['--plan']) throw Error('Dry run requires --source Q4_COVERAGE --tests TEST_SNAPSHOT --suites SUITE_SNAPSHOT --report PLAN');
  return options;
}
const read = path => JSON.parse(fs.readFileSync(resolve(path), 'utf8'));
const rows = value => Array.isArray(value) ? value : value.data;

async function main(args = process.argv.slice(2)) {
  const options = argumentsFor(args), output = resolve(options['--report']);
  // Reserve the report before network activity. No silent overwrite or automatic retry.
  const fd = fs.openSync(output, 'wx', 0o600);
  fs.closeSync(fd);
  let report = { format: 'q4-catalog-import-v1', createdAt: new Date().toISOString(), apply: options.mode === '--apply', completed: [] };
  const save = () => fs.writeFileSync(output, JSON.stringify(report, null, 2) + '\n', { mode: 0o600 });
  save();
  try {
    if (!report.apply) {
      report.source = compactSource(read(options['--source']));
      report.inventory = compactInventory({ tests: rows(read(options['--tests'])), suites: rows(read(options['--suites'])) });
      report.plan = planQ4Import({ source: report.source, ...report.inventory });
      save();
      console.log(`Offline dry run: ${report.plan.operations.length} operations, ${report.plan.blocked.length} blocked. Review ${output}`);
      return report;
    }
    const reviewed = read(options['--plan']);
    if (reviewed.format !== report.format || reviewed.apply !== false || !reviewed.inventory || !reviewed.source
      || !isDeepStrictEqual(reviewed.plan, planQ4Import({ source: reviewed.source, ...reviewed.inventory }))) throw Error('Plan was edited or uses a different importer; generate and review a new dry run');
    report.reviewedPlan = resolve(options['--plan']);
    report.plan = reviewed.plan;
    const base = new URL(process.env.CATALOG_QA_URL || 'https://benchmark-catalog.dev.sberdevices.ru/api');
    if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password || base.search || base.hash || base.pathname !== '/api'
      || !['localhost', '127.0.0.1', 'benchmark-catalog.dev.sberdevices.ru'].includes(base.hostname)
      || (base.hostname === 'benchmark-catalog.dev.sberdevices.ru' && base.protocol !== 'https:')) throw Error('CATALOG_QA_URL must be the DEV or loopback /api URL');
    const cookie = process.env.CATALOG_QA_COOKIE;
    if (!cookie) throw Error('CATALOG_QA_COOKIE must contain an administrator session; never put credentials in a plan or command line');
    const origin = process.env.CATALOG_QA_ORIGIN || base.origin;
    if (new URL(origin).origin !== base.origin) throw Error('CATALOG_QA_ORIGIN must match the API origin');
    report.base = base.href;
    const request = async (path, method = 'GET', body) => {
      const response = await fetch(`${base.href}${path}`, { method, redirect: 'error', signal: AbortSignal.timeout(20_000),
        headers: { 'Content-Type': 'application/json', Cookie: cookie, Origin: origin }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      if (!response.ok) throw Error(`${method} ${path}: HTTP ${response.status}`);
      return { status: response.status, body: await response.json() };
    };
    const profile = (await request('/users/profile')).body;
    if (!['ADMIN', 'SUPERUSER'].includes(profile.role)) throw Error('An administrator session is required');
    const readPath = op => op.kind === 'test' ? `/benchmark-tests/management/${op.id}` : op.path;
    report.preflight = [];
    // Validate every target before starting the batch, including the deployed lock-aware API.
    for (const op of report.plan.operations) {
      const current = (await request(readPath(op))).body;
      assertOperation(op, current);
      report.preflight.push({ id: op.id, kind: op.kind, current });
    }
    save();
    for (const op of report.plan.operations) {
      const current = (await request(readPath(op))).body;
      assertOperation(op, current);
      const entry = { ...op, status: 'pending', beforeSnapshot: current };
      report.completed.push(entry); save();
      let response;
      try { response = await request(op.path, 'PATCH', op.after); }
      catch (error) { throw Error(`Mutation outcome is unknown for ${op.path}; inspect the pending journal and operation status before retrying. ${error.message}`); }
      const receipt = response.body;
      if (response.status !== 202 || !receipt.operationId || receipt.aggregateId !== op.id) throw Error(`Unexpected receipt for ${op.path}; inspect pending journal before retrying`);
      entry.operationId = receipt.operationId; entry.status = 'queued'; save();
      const deadline = Date.now() + 60_000;
      while (entry.status === 'queued' && Date.now() < deadline) {
        const status = (await request(`/benchmark-operations/${encodeURIComponent(receipt.operationId)}`)).body;
        if (status.status === 'applied') entry.status = 'applied';
        else if (status.status === 'rejected') { entry.status = 'rejected'; entry.reasonCode = status.reasonCode; save(); throw Error(`Rejected operation ${receipt.operationId}: ${status.reasonCode}`); }
        else await new Promise(resolve => setTimeout(resolve, 300));
      }
      save();
      if (entry.status !== 'applied') throw Error(`Operation ${receipt.operationId} remains pending; do not resubmit it`);
      const updated = (await request(readPath(op))).body;
      entry.afterSnapshot = updated;
      for (const [field, expected] of Object.entries(op.after)) if (!isDeepStrictEqual(updated[field], expected)) throw Error(`Readback mismatch: ${op.path} ${field}`);
      // Every unrelated public/management field, including metric history and dataset UUIDs, must survive.
      for (const [field, value] of Object.entries(current)) {
        if (!Object.hasOwn(op.after, field) && field !== 'updatedAt' && !isDeepStrictEqual(updated[field], value)) throw Error(`Unexpected readback change: ${op.path} ${field}`);
      }
      entry.status = 'verified'; save();
    }
    report.finishedAt = new Date().toISOString(); save();
    console.log(`Verified ${report.completed.length} Q4 operations. Unmatched/blocked entries were not applied. Receipt: ${output}`);
    return report;
  } catch (error) { report.error = error.message; save(); throw error; }
}
if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { main, argumentsFor };
