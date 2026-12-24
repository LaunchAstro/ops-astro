// SPDX-License-Identifier: AGPL-3.0-only
//
// #1405 (from #853): Git stores a committed symlink's target text as a blob and
// publishes it, but `pnpm secrets` kept only plain files, so a link whose target
// string carries a key, dangling or not, was never read.
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';

it('pnpm secrets reads a committed symlink target that carries a key', () => {
  const root = join(import.meta.dirname, '../..');
  const scratch = mkdtempSync(join(tmpdir(), 'proof-secrets-link-'));
  try {
    const git = (...args: string[]): void => {
      const result = spawnSync('git', args, { cwd: scratch, encoding: 'utf8' });
      expect(result.status, result.stderr).toBe(0);
    };
    git('init', '-q', '-b', 'main');
    copyFileSync(join(root, '.gitleaks.toml'), join(scratch, '.gitleaks.toml'));
    writeFileSync(join(scratch, 'README.md'), 'Plain words.\n');
    const scan = () =>
      spawnSync('node', [join(root, 'scripts/secrets-scan.mjs')], {
        cwd: scratch,
        encoding: 'utf8',
        env: { PATH: process.env['PATH'], HOME: scratch },
      });
    git('add', '.');
    const clean = scan();
    expect(clean.status, clean.stdout + clean.stderr).toBe(0);

    const fixture = `SERVICE_TOKEN="${'0123456789abcdef'.repeat(3)}"`;
    const detectable = spawnSync(
      'gitleaks',
      ['stdin', '--redact', '--exit-code', '42', '--config', '.gitleaks.toml'],
      { cwd: scratch, input: `${fixture}\n`, encoding: 'utf8' },
    );
    expect(detectable.status, 'the fixture is one gitleaks detects').toBe(42);
    // Dangling: nothing exists at the target, so only the link's own text carries the key.
    symlinkSync(fixture, join(scratch, 'service-link'));
    git('add', 'service-link');
    const planted = scan();
    expect(planted.status, planted.stdout + planted.stderr).not.toBe(0);
    expect(planted.stderr).toContain('carries a secret');
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}, 30_000);
