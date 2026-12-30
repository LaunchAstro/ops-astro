// SPDX-License-Identifier: AGPL-3.0-only
// #3750: scripts/ops/nightly-parts.sh lets go of the lock and the slot only while
// they are its own, and a command that will not end cannot keep it from that.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { free, lines } from './nightly-parts-faults.fixture.ts';
import { withNight } from './nightly-parts-night.fixture.ts';

vi.setConfig({ testTimeout: 30_000 });

describe('a lock and a slot a round holds by the end of the night', () => {
  it('are left alone, and the night gives way to the round', () => {
    withNight({ lockLost: 'stays' }, ({ status, log, calls, home }) => {
      expect(status, log).toBe(0);
      const lock = join(home, '.local/state/m5-heavy/lock/holder');
      expect(existsSync(lock) && readFileSync(lock, 'utf8')).toBe('OA-Merge round run pid=1\n');
      const slot = join(home, '.oa-gate-slots/slot-1/pid');
      expect(existsSync(slot) && readFileSync(slot, 'utf8')).toBe('1\n');
      expect(log).toContain("the shared heavy lock is no longer this run's; left alone");
      expect(log).toContain('NIGHTLY-PARTS DEFERRED before the history scan (secrets)');
      expect(lines(calls, 'SCAN')).toEqual(['SCAN content']);
    });
  });
});

describe('a Postgres that never answers', () => {
  it('ends the night within the limit for the whole wait, not one try after another', () => {
    withNight({ hangCall: 'docker exec' }, ({ status, log, home, argv, seconds }) => {
      expect(status, log).toBe(2);
      expect(log).toContain('Postgres did not answer within 120s');
      const tries = argv.filter((line) => line.includes(' docker exec '));
      expect(tries.length).toBeGreaterThan(1);
      expect(tries.length).toBeLessThan(30);
      expect(argv.some((line) => line.includes(' docker rm -f -v cid-fake'))).toBe(true);
      expect(seconds).toBeLessThan(400);
      free(home);
    });
  });
});

// The stand-in leaves a process that holds the command's output for 25 real seconds.
describe('a command that outlives KILL while its output is read', () => {
  it.each([
    ['fetch -q origin main', 2, 'setup failed: fetch of origin/main'],
    ['rev-parse', 2, 'setup failed: no origin/main'],
    ['docker run -d', 2, 'setup failed: a Postgres for tests/a.test.ts#1/2'],
    ['docker port', 2, 'setup failed: a Postgres for tests/a.test.ts#1/2'],
    ['--shard 1/2 --list', 1, 'NIGHTLY-PARTS FAIL'],
    ['gh auth token', 3, 'NIGHTLY-REPORT FAIL tests/a.test.ts: no gh login'],
    ['gh issue list', 3, 'NIGHTLY-REPORT FAIL tests/a.test.ts: gh issue list failed'],
    ['gh issue create', 3, 'NIGHTLY-REPORT FAIL tests/a.test.ts: gh exited 124'],
  ] as const)('does not hold the night: %s', (hangCall, code, reached) => {
    withNight(
      { hangCall, failPart: 'tests/a.test.ts#1/2', env: { NIGHTLY_STEP_LIMIT: '20' } },
      ({ status, log, home, realMs }) => {
        expect(realMs, log).toBeLessThan(18_000);
        expect(status, log).toBe(code);
        // The night got as far as that command, and no other step ended it.
        expect(log).toContain(reached);
        free(home);
      },
    );
  });

  it('lets go of the lock at once when the night is stopped meanwhile', () => {
    withNight({ stopDuring: 'rev-parse' }, ({ status, log, home, realMs }) => {
      expect(realMs, log).toBeLessThan(18_000);
      expect(status, log).toBe(130);
      expect(log).toContain('nightly-parts: slot slot-1');
      expect(log).toContain('== nightly-parts end');
      free(home);
    });
  });
});
