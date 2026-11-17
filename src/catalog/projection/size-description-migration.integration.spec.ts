import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PGlite } from '@electric-sql/pglite';

describe('Text size projection migration', () => {
  it('backfills text and preserves every legacy numeric count and snapshot', async () => {
    const db = new PGlite();
    try {
      await db.exec('CREATE TABLE catalog_test_projections (test_id TEXT PRIMARY KEY, size_in_samples INTEGER, snapshot JSONB)');
      const values = [undefined, null, 'Другое: 50–100 на категорию', 123];
      for (const [index, sizeDescription] of values.entries()) {
        await db.query('INSERT INTO catalog_test_projections VALUES ($1, $2, $3)', [String(index), index * 100, JSON.stringify({ specification: { sizeInSamples: index * 100, sizeDescription } })]);
      }
      await db.exec(readFileSync(resolve('prisma/migrations/20261116090000_add_size_description/migration.sql'), 'utf8'));
      const { rows } = await db.query<{ size_description: string | null; size_in_samples: number; snapshot: unknown }>(
        'SELECT * FROM catalog_test_projections ORDER BY test_id'
      );
      expect(rows.map((row) => row.size_description)).toEqual([null, null, values[2], null]);
      expect(rows.map((row) => row.size_in_samples)).toEqual([0, 100, 200, 300]);
      const snapshots = values.map((sizeDescription, index) =>
        JSON.parse(JSON.stringify({ specification: { sizeInSamples: index * 100, sizeDescription } }))
      );
      expect(rows.map((row) => row.snapshot)).toEqual(snapshots);
    } finally {
      await db.close();
    }
  });
});
