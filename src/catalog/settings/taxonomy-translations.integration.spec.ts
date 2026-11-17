import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { TAXONOMY_TRANSLATIONS } from './taxonomy-translations';

const groups = [
  ['macroGroups', 'taxonomy_macro_groups'],
  ['subGroups', 'taxonomy_sub_groups'],
  ['abilityTaxons', 'taxonomy_ability_taxons'],
] as const;
const migration = readFileSync(resolve('prisma/migrations/20261116120000_approved_taxonomy_translations/migration.sql'), 'utf8');

async function createDictionaries(db: PGlite) {
  for (const [group, table] of groups) {
    const parent = 'subGroups' === group ? 'macro_group_id, ' : '';
    await db.exec(`CREATE TABLE ${table} (id TEXT PRIMARY KEY, name TEXT, name_en TEXT, macro_group_id TEXT DEFAULT 'parent', updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP);
      CREATE UNIQUE INDEX ${table}_name_key ON ${table}(${parent}lower(name));
      CREATE UNIQUE INDEX ${table}_name_en_key ON ${table}(${parent}lower(name_en));`);
  }
}

it('migrates approved names twice without replacing dictionary identities or custom labels', async () => {
  const db = new PGlite();
  try {
    await createDictionaries(db);
    for (const [group, table] of groups) {
      const rows = Object.keys(TAXONOMY_TRANSLATIONS[group]).map((en, index) => ({ id: `${group}-${index}`, name: en, name_en: en }));
      rows.push({ id: 'custom', name: 'Своя метка', name_en: 'Custom label' });
      await db.query(`INSERT INTO ${table}(id, name, name_en) SELECT id, name, name_en FROM jsonb_to_recordset($1::JSONB) AS r(id TEXT, name TEXT, name_en TEXT)`, [JSON.stringify(rows)]);
    }
    await db.exec(migration);
    await db.exec(migration);
    for (const [group, table] of groups) {
      const result = await db.query(`SELECT id, name, name_en FROM ${table}`);
      expect(result.rows).toEqual(expect.arrayContaining([
        { id: 'custom', name: 'Своя метка', name_en: 'Custom label' },
        ...Object.entries(TAXONOMY_TRANSLATIONS[group]).map(([en, ru], index) => ({ id: `${group}-${index}`, name: ru, name_en: en })),
      ]));
      expect(result.rows).toHaveLength(Object.keys(TAXONOMY_TRANSLATIONS[group]).length + 1);
    }
  } finally {
    await db.close();
  }
});

it('keeps both UUIDs on a case-insensitive custom-name collision while applying other translations', async () => {
  const db = new PGlite();
  try {
    await createDictionaries(db);
    const expected = new Map<string, { id: string; name: string; name_en: string }[]>();
    for (const [group, table] of groups) {
      const [[blockedEn, blockedRu], [normalEn, normalRu]] = Object.entries(TAXONOMY_TRANSLATIONS[group]);
      const rows = [
        { id: randomUUID(), name: blockedEn, name_en: blockedEn },
        { id: randomUUID(), name: blockedRu.toUpperCase(), name_en: 'Custom editorial label' },
        { id: randomUUID(), name: normalEn, name_en: normalEn },
        { id: randomUUID(), name: 'Whitespace-distinct custom label', name_en: `${normalEn} ` },
      ];
      await db.query(`INSERT INTO ${table}(id, name, name_en) SELECT id, name, name_en FROM jsonb_to_recordset($1::JSONB) AS r(id TEXT, name TEXT, name_en TEXT)`, [JSON.stringify(rows)]);
      expected.set(table, [rows[0], rows[1], { ...rows[2], name: normalRu }, rows[3]]);
      if ('subGroups' === group) {
        const otherParent = { id: randomUUID(), name: normalRu, name_en: 'Custom subgroup in another parent' };
        await db.query(`INSERT INTO ${table}(id, name, name_en, macro_group_id) VALUES ($1, $2, $3, 'other-parent')`, [otherParent.id, otherParent.name, otherParent.name_en]);
        expected.get(table)!.push(otherParent);
      }
    }
    await db.exec(migration);
    await db.exec(migration);
    for (const [, table] of groups) {
      const { rows } = await db.query(`SELECT id, name, name_en FROM ${table}`);
      expect(rows).toEqual(expect.arrayContaining(expected.get(table)!));
      expect(rows).toHaveLength(expected.get(table)!.length);
    }
  } finally {
    await db.close();
  }
});
