import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, delimiter, dirname, join, resolve } from 'node:path';

const projectRoot = resolve(__dirname, '../../..');
const shell = 'win32' === process.platform ? 'C:/Program Files/Git/bin/sh.exe' : '/bin/sh';
const runtimeSource = readFileSync(join(projectRoot, 'scripts/run-runtime.sh'), 'utf8');

describe('Catalogue deployment runtime', () => {
  let directory: string;
  let commandLog: string;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'catalog-runtime-'));
    commandLog = join(directory, 'commands.log');
    // Replace only the container filesystem boundary. Execute the remaining
    // production script with real sh so set -e, command order and exec are tested.
    expect(runtimeSource.split('. /vault/secrets/config')).toHaveLength(2);
    writeFileSync(join(directory, 'runtime.sh'), runtimeSource.replace(
      '. /vault/secrets/config', '. "$RUNTIME_TEST_VAULT"'
    ));
    writeFileSync(join(directory, 'vault-config'), 'export THIRD_PARTY_API_KEY=test-only-key\n');
    writeFileSync(join(directory, 'npm'), [
      '#!/bin/sh',
      'printf "%s\\n" "$*" >> "$RUNTIME_TEST_LOG"',
      'if [ "$2" = "$RUNTIME_TEST_FAIL_SCRIPT" ]; then exit 47; fi',
      'exit 0',
      '',
    ].join('\n'), { mode: 0o755 });
  });

  afterEach(() => {
    if (!directory) return;
    const target = resolve(directory);
    if (dirname(target) !== resolve(tmpdir()) || !basename(target).startsWith('catalog-runtime-')) {
      throw new Error('Refusing to remove a directory outside the test fixtures');
    }
    rmSync(target, { recursive: true, force: true });
  });

  function run(mode?: string, failingScript = '') {
    const result = spawnSync(shell, [join(directory, 'runtime.sh'), ...(mode ? [mode] : [])], {
      cwd: projectRoot,
      env: {
        ...process.env,
        // npm is a local executable fixture; these tests never invoke Prisma,
        // Nest, the real npm CLI, a database or a model service.
        PATH: `${directory}${delimiter}${process.env.PATH ?? ''}`,
        RUNTIME_TEST_VAULT: join(directory, 'vault-config'),
        RUNTIME_TEST_LOG: commandLog,
        RUNTIME_TEST_FAIL_SCRIPT: failingScript,
      },
      encoding: 'utf8',
      timeout: 10_000,
    });
    if (result.error) throw result.error;
    const commands = existsSync(commandLog)
      ? readFileSync(commandLog, 'utf8').trim().split(/\r?\n/)
      : [];
    return { ...result, commands };
  }

  it('imports after migrations and before embeddings in sync mode', () => {
    const result = run('sync');
    expect(result.status).toBe(0);
    expect(result.commands).toEqual([
      'run prisma:migrate:deploy', 'run catalog:sync:prod', 'run search:sync:prod',
    ]);
  });

  it.each(['serve', undefined])('imports before the API in mode %s without an init container', (mode) => {
    const result = run(mode);
    expect(result.status).toBe(0);
    expect(result.commands).toEqual([
      'run prisma:migrate:deploy', 'run catalog:sync:prod', 'run start:prod',
    ]);
  });

  it.each(['sync', 'serve'])('stops %s on a failed migration before importing', (mode) => {
    const result = run(mode, 'prisma:migrate:deploy');
    expect(result.status).toBe(47);
    expect(result.commands).toEqual(['run prisma:migrate:deploy']);
  });

  it.each(['sync', 'serve'])('stops %s on a failed catalogue import', (mode) => {
    const result = run(mode, 'catalog:sync:prod');
    expect(result.status).toBe(47);
    expect(result.commands).toEqual(['run prisma:migrate:deploy', 'run catalog:sync:prod']);
    expect(result.stderr).not.toContain('Embedding index unavailable');
  });

  it('allows text search startup when only embedding indexing fails', () => {
    const result = run('sync', 'search:sync:prod');
    expect(result.status).toBe(0);
    expect(result.commands).toEqual([
      'run prisma:migrate:deploy', 'run catalog:sync:prod', 'run search:sync:prod',
    ]);
    expect(result.stderr).toContain('Embedding index unavailable; starting with text search');
  });

  it('propagates an API startup failure after a successful import', () => {
    const result = run('serve', 'start:prod');
    expect(result.status).toBe(47);
    expect(result.commands).toEqual([
      'run prisma:migrate:deploy', 'run catalog:sync:prod', 'run start:prod',
    ]);
  });

  it('rejects an unknown mode before running deployment commands', () => {
    const result = run('unsupported');
    expect(result.status).toBe(2);
    expect(result.commands).toEqual([]);
    expect(result.stderr).toContain('Expected serve or sync');
  });
});
