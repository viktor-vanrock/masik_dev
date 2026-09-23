// Package the reviewed offline export into the release; no database access.
const { createHash } = require('node:crypto');
const { readFileSync, writeFileSync, mkdirSync } = require('node:fs');
const { resolve } = require('node:path');

const source = resolve(process.argv[2] || 'data/catalog-export/q3');
const rawCatalog = readFileSync(resolve(source, 'catalog-api.json'));
const rawManifest = readFileSync(resolve(source, 'catalog-import-manifest.json'));
const catalog = JSON.parse(rawCatalog);
const manifest = JSON.parse(rawManifest);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
if (catalog.benchmarkTests.length !== manifest.records.length || manifest.identityCollisions.length) {
  throw new Error('Catalogue rows are incomplete or have unresolved identity collisions');
}
const bundle = {
  formatVersion: 1,
  source: {
    file: manifest.sourceFile, sheet: manifest.sheet, sha256: manifest.sha256,
    catalogSha256: hash(rawCatalog), manifestSha256: hash(rawManifest),
  },
  benchmarks: catalog.benchmarks,
  benchmarkTests: manifest.records.map((record, index) => {
    if (record.index !== index || !catalog.benchmarks[record.benchmarkIndex]) {
      throw new Error(`Invalid catalogue index at Excel row ${record.excelRow}`);
    }
    return {
      excelRow: record.excelRow,
      benchmarkIndex: record.benchmarkIndex,
      body: catalog.benchmarkTests[index],
      lookupBindings: Object.fromEntries(Object.entries(record.lookupBindings).map(([field, binding]) => [field, {
        dictionary: binding.dictionary, labels: binding.labels, many: binding.many,
        aliases: binding.aliases, sourceLabels: binding.sourceLabels,
        selection: binding.selection,
        requiresMappingApproval: binding.requiresMappingApproval,
      }])),
    };
  }),
};
const target = resolve(__dirname, '../data');
mkdirSync(target, { recursive: true });
writeFileSync(resolve(target, 'catalog-seed.json'), JSON.stringify(bundle, null, 2) + '\n');
console.log(`Packaged ${bundle.benchmarks.length} benchmarks and ${bundle.benchmarkTests.length} tests`);
