// SPDX-License-Identifier: AGPL-3.0-only
// #3750: on 24 December 2026 the last history scan step froze behind a macOS
// privacy prompt and scripts/ops/nightly-parts.sh kept the M5's heavy lock. No
// step may hold the night, its lock or its slot past its own limit.
import { existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { free, lines } from './nightly-parts-faults.fixture.ts';
import { ran, withNight } from './nightly-parts-night.fixture.ts';

vi.setConfig({ testTimeout: 30_000 });

describe('a history scan step that never returns', () => {
  it.each(['content', 'secrets'] as const)(
    'is stopped at its limit and reported as failed, never as a pass (%s)',
    (hangScan) => {
      withNight(
        { hangScan, env: { NIGHTLY_SCAN_LIMIT: '20' } },
        ({ status, log, calls, home, seconds }) => {
          expect(status, log).toBe(1);
          expect(log).toContain(`NIGHTLY-HISTORY FAIL ${hangScan}`);
          expect(log).toContain('over the 20s scan limit');
          expect(log).not.toMatch(/NIGHTLY-(HISTORY|PARTS) PASS/u);
          expect(calls).toContain('[nightly parts: history red on main]');
          expect(calls).toContain(`Red parts: ${hangScan} (over the 20s limit)`);
          expect(calls).toContain('did not finish');
          // The other scan step and the parts still run.
          expect(lines(calls, 'SCAN')).toEqual(['SCAN content', 'SCAN secrets']);
          expect(ran(calls)).toHaveLength(4);
          expect(seconds).toBeLessThan(300);
          free(home);
        },
      );
    },
  );
});

describe('before each history scan step', () => {
  it('gives way to a round that took its lock during the last one', () => {
    withNight({ lockDuringScan: true }, ({ status, log, calls, home }) => {
      expect(status, log).toBe(0);
      expect(lines(calls, 'SCAN')).toEqual(['SCAN content']);
      expect(log).toMatch(/waiting before the history scan \(secrets\): heavy lock .* held by/u);
      expect(log).toContain('NIGHTLY-PARTS DEFERRED before the history scan (secrets)');
      expect(log).not.toMatch(/NIGHTLY-(HISTORY|PARTS) PASS/u);
      expect(ran(calls)).toEqual([]);
      free(home);
    });
  });

  it('defers the night once the deadline has passed, even on a free M5', () => {
    withNight({ scanSeconds: 900 }, ({ status, log, calls, home }) => {
      expect(status, log).toBe(0);
      expect(lines(calls, 'SCAN')).toEqual(['SCAN content']);
      expect(log).toMatch(/DEFERRED before the history scan \(secrets\) .*deadline has passed/u);
      expect(log).not.toMatch(/NIGHTLY-(HISTORY|PARTS) PASS/u);
      free(home);
    });
  });

  it('still reports a scan step that was red before the night deferred', () => {
    withNight({ failScan: 'content', scanSeconds: 900 }, ({ status, log, calls }) => {
      expect(status, log).toBe(1);
      expect(calls).toContain('[nightly parts: history red on main]');
      expect(calls).toContain('Red parts: content');
    });
  });

  it('keeps a finding out of the public issue and the shared log', () => {
    withNight({ failScan: 'secrets' }, ({ status, log, calls }) => {
      expect(status, log).toBe(1);
      expect(calls).toContain('Red parts: secrets');
      expect(calls + log).not.toContain('a private finding');
    });
  });
});

describe('the clean-up', () => {
  it('lets go of the lock and the slot before any other step', () => {
    withNight({}, ({ status, log, calls, home }) => {
      expect(status, log).toBe(0);
      expect(lines(calls, 'CLEAN')).toEqual([
        'CLEAN remove shared-lock=free slot=free',
        'CLEAN prune shared-lock=free slot=free',
      ]);
      free(home);
    });
  });

  it.each(['remove', 'prune'] as const)(
    'ends inside its limit when git worktree %s never returns, and says so',
    (hangCleanup) => {
      withNight(
        { hangCleanup, env: { NIGHTLY_CLEANUP_LIMIT: '20' } },
        ({ status, log, calls, home, seconds }) => {
          expect(status, log).toBe(0);
          expect(log).toMatch(
            new RegExp(`NIGHTLY-CLEANUP FAIL worktree ${hangCleanup}.*20s limit`, 'u'),
          );
          expect(log).toContain('== nightly-parts end');
          // The steps after the stuck one still run.
          expect(lines(calls, 'CLEAN')).toHaveLength(2);
          expect(seconds).toBeLessThan(300);
          free(home);
        },
      );
    },
  );
});

const CLONE = '.local/state/ops-astro-nightly-parts/clone';
const GUARDED = ['Desktop', 'Documents', 'Downloads'];

describe('the folder it works from', () => {
  it('names no path under Desktop, Documents or Downloads in any step', () => {
    // One red part and one red scan, so the reporting steps run too.
    withNight(
      { failScan: 'content', failPart: 'tests/a.test.ts#1/2', noClone: 'ok' },
      ({ log, calls, home, argv }) => {
        expect(log).toContain('NIGHTLY-PARTS FAIL');
        for (const word of ['git', 'pnpm', 'docker', 'gh', 'node'])
          expect(
            argv.some((line) => line.includes(` ${word} `)),
            word,
          ).toBe(true);
        for (const folder of GUARDED) {
          expect(argv.filter((line) => line.includes(join(home, folder)))).toEqual([]);
          expect(log + calls).not.toContain(join(home, folder));
          expect(existsSync(join(home, folder))).toBe(false);
        }
        expect(argv.some((line) => line.includes(join(home, CLONE)))).toBe(true);
      },
    );
  });

  it.each(GUARDED)('refuses a clone in %s, before it takes the lock', (folder) => {
    withNight({ cloneIn: `${folder}/ops-astro` }, ({ status, log, calls, home }) => {
      expect(status, log).toBe(2);
      expect(log).toContain('setup failed: in a folder macOS guards: clone;');
      expect(log).not.toContain('shared heavy lock');
      expect(calls).not.toContain('GIT ');
      free(home);
    });
  });

  it('opens nothing in a guarded folder to name the holder of a lock listed there', () => {
    withNight({ lock: 'listed', lockIn: 'Desktop/round/oa4-heavy' }, ({ status, log }) => {
      expect(status, log).toBe(0);
      expect(log).toMatch(/heavy lock .* held by a holder not read/u);
      expect(log).toContain('NIGHTLY-PARTS DEFERRED');
    });
  });
});

describe('the one setting for its folders', () => {
  // #3752: one setting for the clone and the checkouts, which its containers mount.
  it('puts the clone and the checkouts under the one setting', () => {
    const env = { NIGHTLY_ROOT: join(tmpdir(), `nightly-root-${String(process.pid)}`) };
    try {
      withNight({ noClone: 'ok', env }, ({ status, log, calls, home, argv }) => {
        expect(status, log).toBe(0);
        expect(existsSync(join(env.NIGHTLY_ROOT, 'clone'))).toBe(true);
        expect(lines(calls, 'LOOK')[0]).toContain(`LOOK ${env.NIGHTLY_ROOT}/checkouts/`);
        expect(argv.filter((line) => line.includes(join(home, 'trials')))).toEqual([]);
        expect(argv.filter((line) => line.includes(join(home, CLONE)))).toEqual([]);
      });
    } finally {
      rmSync(env.NIGHTLY_ROOT, { recursive: true, force: true });
    }
  });

  it.each(GUARDED)('names both folders and stops when the one setting is in %s', (folder) => {
    withNight({ rootIn: `${folder}/runs` }, ({ status, log, calls, home }) => {
      expect(status, log).toBe(2);
      expect(log).toContain(`GUARDED FOLDER ${join(home, folder, 'runs/clone')}`);
      expect(log).toContain(`GUARDED FOLDER ${join(home, folder, 'runs/checkouts')}`);
      expect(log).toContain('setup failed: in a folder macOS guards: clone, checkouts;');
      expect(calls).not.toContain('GIT ');
      free(home);
    });
  });
});

describe('a missing clone', () => {
  it('is made once: main only, its whole history, no checked-out files', () => {
    withNight({ noClone: 'ok' }, ({ status, log, calls, home }) => {
      expect(status, log).toBe(0);
      const [made, ...more] = calls.split('\n').filter((line) => line.startsWith('GIT clone'));
      expect(more).toEqual([]);
      expect(made).toContain('--no-checkout --single-branch --branch main');
      expect(made).not.toContain('--depth');
      expect(existsSync(join(home, CLONE))).toBe(true);
    });
  });

  it.each(['fail', 'hang'] as const)(
    'ends the night with a plain error when it cannot be made (%s)',
    (noClone) => {
      withNight(
        { noClone, env: { NIGHTLY_STEP_LIMIT: '60' } },
        ({ status, log, calls, home, seconds }) => {
          expect(status, log).toBe(2);
          expect(log).toContain('setup failed: no clone, and it could not be made');
          expect(calls).toContain('[nightly parts: setup red on main]');
          expect(existsSync(join(home, CLONE))).toBe(false);
          expect(seconds).toBeLessThan(300);
          free(home);
        },
      );
    },
  );
});
