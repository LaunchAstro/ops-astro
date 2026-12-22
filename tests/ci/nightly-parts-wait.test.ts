// SPDX-License-Identifier: AGPL-3.0-only
// #3665: scripts/ops/nightly-parts.sh runs only while the M5 is free, defers at
// its deadline, starts once a night, runs each part on its own, and reports a
// red night or says it could not.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { ran, SHA, withNight } from './nightly-parts-night.fixture.ts';

// Each case runs the whole script on a fake machine: seconds, not the 5 s default.
vi.setConfig({ testTimeout: 30_000 });

describe('a free M5', () => {
  it('runs every part of every split suite on its own, holding the shared heavy lock', () => {
    withNight({}, ({ status, log, calls, home }) => {
      expect(status, log).toBe(0);
      expect(ran(calls)).toEqual([
        'RUN tests/a.test.ts#1/2 shared-lock=held',
        'RUN tests/a.test.ts#2/2 shared-lock=held',
        'RUN tests/b.test.ts#1/2 shared-lock=held',
        'RUN tests/b.test.ts#2/2 shared-lock=held',
      ]);
      expect(log).toContain(`NIGHTLY-PARTS PASS sha=${SHA}`);
      expect(existsSync(join(home, '.local/state/m5-heavy/lock'))).toBe(false);
    });
  });
});

describe('a held heavy lock', () => {
  it.each(['shared', 'listed'] as const)(
    'waits while a heavy lock (%s) is held, then defers at the deadline and exits 0',
    (lock) => {
      withNight({ lock }, ({ status, log, calls }) => {
        expect(status, log).toBe(0);
        expect(log).toMatch(/waiting before the night: heavy lock .* held by OA-Merge/u);
        expect(log).toContain('NIGHTLY-PARTS DEFERRED');
        expect(calls).not.toContain('GIT fetch');
        expect(ran(calls)).toEqual([]);
      });
    },
  );

  it('reports a shared lock whose holder is dead, and never breaks it', () => {
    withNight(
      { lock: 'shared', env: { HOLDER: 'nightly-parts 2026-12-23T16:00:00Z pid=99999999' } },
      ({ log, home }) => {
        expect(log).toContain('pid 99999999 is not running');
        expect(log).toContain('NIGHTLY-PARTS DEFERRED');
        expect(existsSync(join(home, '.local/state/m5-heavy/lock/holder'))).toBe(true);
      },
    );
  });

  it('waits, rather than skips, and runs once the lock goes', () => {
    withNight({ lock: 'listed', releaseAfter: 300 }, ({ status, log, calls }) => {
      expect(status, log).toBe(0);
      expect(log).toContain('waiting before the night');
      expect(ran(calls)).toHaveLength(4);
      expect(log).not.toContain('DEFERRED');
    });
  });
});

// Q80: round test runs come first. A lock taken mid-run pauses the night after
// its current part, which is never killed for it.
describe('a round that takes its lock mid-run', () => {
  it('pauses after the current part and defers once the deadline passes', () => {
    withNight({ lockAfterFirstPart: true }, ({ status, log, calls }) => {
      expect(status, log).toBe(0);
      expect(ran(calls)).toEqual(['RUN tests/a.test.ts#1/2 shared-lock=held']);
      expect(log).toContain('NIGHTLY-PART PASS tests/a.test.ts#1/2');
      expect(log).toMatch(
        /waiting before tests\/a\.test\.ts#2\/2: heavy lock .* held by OA-Merge/u,
      );
      expect(log).toContain('NIGHTLY-PARTS DEFERRED before tests/a.test.ts#2/2');
    });
  });

  it('resumes when the lock goes, before the deadline', () => {
    withNight({ lockAfterFirstPart: true, releaseAfter: 180 }, ({ status, log, calls }) => {
      expect(status, log).toBe(0);
      expect(log).toContain('waiting before tests/a.test.ts#2/2');
      expect(ran(calls)).toHaveLength(4);
      expect(log).toContain(`NIGHTLY-PARTS PASS sha=${SHA}`);
    });
  });
});

describe('a loaded M5', () => {
  it.each(['12.00', '17.30'])('starts no part at a 1-minute load of %s', (load) => {
    withNight({ load }, ({ status, log, calls }) => {
      expect(status, log).toBe(0);
      expect(log).toContain(`1-minute load ${load}`);
      expect(log).toContain('NIGHTLY-PARTS DEFERRED');
      expect(ran(calls)).toEqual([]);
    });
  });

  it('re-checks before each part and admits no new part once the load climbs', () => {
    withNight({ loadAfterFirstPart: '14.00' }, ({ status, log, calls }) => {
      expect(status, log).toBe(0);
      expect(ran(calls)).toEqual(['RUN tests/a.test.ts#1/2 shared-lock=held']);
      expect(log).toMatch(/waiting before tests\/a\.test\.ts#2\/2: 1-minute load 14\.00/u);
      expect(log).toContain('NIGHTLY-PARTS DEFERRED');
    });
  });

  it('reports the red parts already run when it defers mid-suite', () => {
    withNight(
      { failPart: 'tests/a.test.ts#1/2', loadAfterFirstPart: '14.00' },
      ({ status, log, calls }) => {
        expect(status, log).toBe(1);
        expect(log).toContain('NIGHTLY-PARTS DEFERRED');
        expect(calls).toContain('[nightly parts: tests/a.test.ts red on main]');
        expect(calls).toContain('Red parts: 1/2');
      },
    );
  });

  it('defers at a deadline the plist sets', () => {
    withNight({ lock: 'shared', env: { NIGHTLY_DEADLINE: '02:05' } }, ({ log }) =>
      expect(log).toMatch(/DEFERRED.*02:05/u),
    );
  });
});

describe('one start a night', () => {
  it('makes a second start on the same night do nothing', () => {
    withNight(
      {},
      ({ status, log, calls }) => {
        expect(status, log).toBe(0);
        expect(calls.split('\n').filter((line) => line === 'GIT fetch')).toHaveLength(1);
        expect(log).toContain('already started tonight');
      },
      true,
    );
  });
});

describe('a red part', () => {
  it('names the part and its failing assertion in the one issue for the suite', () => {
    withNight({ failPart: 'tests/b.test.ts#2/2' }, ({ status, log, calls }) => {
      expect(status, log).toBe(1);
      expect(log).toContain('NIGHTLY-PART FAIL tests/b.test.ts#2/2');
      const creates = calls.split('\n').filter((line) => line.startsWith('CALL [issue] [create]'));
      expect(creates).toHaveLength(1);
      expect(creates[0]).toContain('[nightly parts: tests/b.test.ts red on main]');
      const body = calls.slice(calls.indexOf('CALL [issue] [create]'));
      expect(body).toContain('Red parts: 2/2');
      expect(body).toContain("AssertionError: expected 'SCOPE_NOT_GRANTED' to be 'ok'");
      expect(log).toContain('nightly-parts: tests/b.test.ts red; opened');
    });
  });

  it('ends a part past its own limit and names that part, not the suite', () => {
    withNight(
      { hangPart: 'tests/a.test.ts#1/2', env: { NIGHTLY_PART_LIMIT: '10' } },
      ({ status, log, calls }) => {
        expect(status, log).toBe(1);
        expect(log).toContain('tests/a.test.ts#1/2 over the 10s part limit');
        expect(ran(calls)).toHaveLength(4);
        expect(calls).toContain('Red parts: 1/2');
      },
    );
  });

  it('logs a report that could not be filed as a failure, and never says it opened one', () => {
    withNight({ failPart: 'tests/a.test.ts#1/2', gh: 'fail' }, ({ status, log }) => {
      expect(status, log).toBe(3);
      expect(log).toContain('NIGHTLY-REPORT FAIL tests/a.test.ts');
      expect(log).not.toContain('opened');
    });
  });
});
