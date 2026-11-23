import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PGlite } from '@electric-sql/pglite';

describe('Contact company migration', () => {
  it('preserves existing contacts and adds a nullable company with a 200-character limit', async () => {
    const db = new PGlite();
    try {
      await db.exec('CREATE TABLE contact_requests (id INTEGER PRIMARY KEY, full_name VARCHAR(100) NOT NULL, request_hash VARCHAR(64))');
      await db.query('INSERT INTO contact_requests VALUES ($1, $2, $3)', [1, 'Иван Иванов', 'legacy-hash']);
      await db.exec(readFileSync(resolve('prisma/migrations/20261119090000_add_contact_company/migration.sql'), 'utf8'));
      expect((await db.query('SELECT * FROM contact_requests')).rows).toEqual([
        { id: 1, full_name: 'Иван Иванов', request_hash: 'legacy-hash', company: null },
      ]);
      const company = 'Я'.repeat(200);
      await db.query('UPDATE contact_requests SET company = $1 WHERE id = 1', [company]);
      expect((await db.query('SELECT company FROM contact_requests')).rows).toEqual([{ company }]);
      await expect(db.query('UPDATE contact_requests SET company = $1 WHERE id = 1', [`${company}Я`]))
        .rejects.toMatchObject({ code: '22001' });
    } finally {
      await db.close();
    }
  });
});
