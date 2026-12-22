// SPDX-License-Identifier: AGPL-3.0-only
/* oxlint-disable max-lines-per-function -- one hook run end to end, as its first-push twin */
//
// #1405: the hook's lockfile step listed versions with plain `git log -- pnpm-lock.yaml`.
// History simplification drops a side branch merged back with `-s ours`, so the
// lockfile version that side branch published was never read. CI's step already
// uses `--full-history` (#1842); the hook must too.
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';

it('the pre-push hook reads the lockfile a side branch merged with -s ours published', () => {
  const root = join(import.meta.dirname, '../..');
  const scratch = mkdtempSync(join(tmpdir(), 'proof-side-lockfile-'));
  try {
    for (const dir of ['.husky', 'scripts', 'tests/gate'])
      mkdirSync(join(scratch, dir), { recursive: true });
    copyFileSync(join(root, '.husky/pre-push'), join(scratch, '.husky/pre-push'));
    copyFileSync(join(root, '.gitleaks.toml'), join(scratch, '.gitleaks.toml'));
    cpSync(join(root, 'scripts/gate'), join(scratch, 'scripts/gate'), { recursive: true });
    for (const file of [
      'public-content-check.mjs',
      'candidate-snapshot.mjs',
      'history-objects.mjs',
      'public-addresses.mjs',
    ])
      copyFileSync(join(root, 'scripts', file), join(scratch, 'scripts', file));
    for (const file of ['canary.txt', 'shape-canary.txt'])
      copyFileSync(join(root, 'tests/gate', file), join(scratch, 'tests/gate', file));
    const git = (...args: string[]): string => {
      const result = spawnSync('git', args, { cwd: scratch, encoding: 'utf8' });
      expect(result.status, result.stderr).toBe(0);
      return result.stdout.trim();
    };
    git('init', '-q', '-b', 'main');
    git('config', 'user.name', 'Synthetic review');
    git('config', 'user.email', 'proof@example.invalid');
    git('config', 'commit.gpgsign', 'false');
    const lockfile = readFileSync(join(root, 'pnpm-lock.yaml'), 'utf8');
    writeFileSync(join(scratch, 'pnpm-lock.yaml'), lockfile);
    git('add', '.');
    git('commit', '-qm', 'clean control');
    const terms = join(scratch, '.git', 'terms.txt');
    writeFileSync(terms, 'zq-made-up-term\n');
    const hook = () =>
      spawnSync('sh', ['-e', '.husky/pre-push'], {
        cwd: scratch,
        encoding: 'utf8',
        input: `refs/heads/main ${git('rev-parse', 'HEAD')} refs/heads/main ${'0'.repeat(40)}\n`,
        env: { PATH: process.env['PATH'], HOME: scratch, HUB_GATE_TERMS: terms },
      });
    const clean = hook();
    expect(clean.status, clean.stdout + clean.stderr).toBe(0);

    // The side branch publishes a lockfile with a key; main merges it keeping its own file.
    git('checkout', '-q', '-b', 'side');
    const fixture = `# SERVICE_TOKEN="${'0123456789abcdef'.repeat(3)}"\n`;
    writeFileSync(join(scratch, 'pnpm-lock.yaml'), lockfile + fixture);
    git('commit', '-qam', 'side lockfile');
    git('checkout', '-q', 'main');
    writeFileSync(join(scratch, 'README.md'), 'Plain words.\n');
    git('add', 'README.md');
    git('commit', '-qm', 'main change');
    git('merge', '-q', '--no-ff', '-s', 'ours', '-m', 'merge side, keeping main', 'side');
    expect(readFileSync(join(scratch, 'pnpm-lock.yaml'), 'utf8')).toBe(lockfile);

    const planted = hook();
    expect(planted.status, planted.stdout + planted.stderr).not.toBe(0);
    expect(planted.stdout, 'refused by the lockfile step, not another').toContain(
      'pnpm-lock.yaml at',
    );
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}, 30_000);
