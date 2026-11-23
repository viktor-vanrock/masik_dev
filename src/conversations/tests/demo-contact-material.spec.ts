import { readFileSync } from 'node:fs';
import { demoContactMaterial } from '../demo-contact-material';

const prepared = JSON.parse(readFileSync(`${__dirname}/../../../test/fixtures/demo-prepared-context.json`, 'utf8'));
const requirements = { goal: 'Evaluate support', scope: 'Email', output_format: 'Instruction', language: 'Russian', evaluation: 'Accuracy', task_count: '2' };
const imported = { requirements, demo_import: { kind: 'demo_import' } };

it('accepts saved prepared material before and after completion without exposing a guessed brief', () => {
  for (const status of ['active', 'completed']) expect(demoContactMaterial(status, prepared)).toEqual({
    kind: 'prepared_brief', revision: prepared.prepared_brief.revision, preparedBrief: prepared.prepared_brief,
  });
  expect(demoContactMaterial('completed', null)).toBeNull();
  expect(demoContactMaterial('completed', { requirements })).toBeNull();
});

it.each([undefined, 'demo_constructor'])('accepts existing completed imported or constructed material (%s)', source => {
  expect(demoContactMaterial('completed', { ...imported, requirements: { ...requirements, private: 'not snapshotted' },
    demo_import: { ...imported.demo_import, source } })).toEqual({ kind: 'completed_demo', requirements });
  expect(demoContactMaterial('active', imported)).toBeNull();
});

it.each([null, {}, { ...requirements, goal: ' ' }, { ...requirements, language: [] },
  { ...requirements, task_count: '0' }, { ...requirements, task_count: '101' }, { ...requirements, task_count: 'NaN' }])(
  'rejects incomplete or invalid completed material: %j', saved => {
    expect(demoContactMaterial('completed', { ...imported, requirements: saved })).toBeNull();
  }
);
