// SPDX-License-Identifier: AGPL-3.0-only
// #3750: no scan step and no part of scripts/ops/nightly-parts.sh runs unless the night
// holds the M5's shared lock itself, and while it waits it holds nothing up.
import { describe, expect, it, vi } from 'vitest';

import { free, lines } from './nightly-parts-faults.fixture.ts';
import { ran, withNight } from './nightly-parts-night.fixture.ts';

vi.setConfig({ testTimeout: 30_000 });

/** Every step that ran did so under this run's own lock. */
const allUnderItsOwnLock = (calls: string, log: string, steps: number) => {
  const pid = /^== nightly-parts .* pid (\d+)$/mu.exec(log)?.[1] ?? 'none';
  const holders = lines(calls, 'HOLDER');
  expect(holders).toHaveLength(steps);
  for (const holder of holders) expect(holder).toMatch(new RegExp(` pid=${pid}$`, 'u'));
};

describe('a night that lost the shared lock', () => {
  it.each([
    ['a round took it and ended', 'ends', 300],
    ['nobody took it', 'gone', undefined],
    ['a round takes it just as the night wants it back', 'race', 300],
  ] as const)('takes it again before the next step: %s', (_name, lockLost, releaseAfter) => {
    withNight(
      { lockLost, ...(releaseAfter === undefined ? {} : { releaseAfter }) },
      ({ status, log, calls, home }) => {
        expect(status, log).toBe(0);
        expect(lines(calls, 'SCAN')).toEqual(['SCAN content', 'SCAN secrets']);
        expect(ran(calls)).toHaveLength(4);
        allUnderItsOwnLock(calls, log, 6);
        if (releaseAfter !== undefined)
          expect(log).toContain('waiting before the history scan (secrets)');
        free(home);
      },
    );
  });
});

describe('a night that waits', () => {
  it.each([
    ['for a round lock', { lockAfterFirstPart: true, releaseAfter: 180 }],
    ['for a round lock during the scans', { lockDuringScan: true, releaseAfter: 180 }],
  ] as const)('leaves the shared lock free meanwhile, and takes it again: %s', (_name, opts) => {
    withNight(opts, ({ status, log, calls, home }) => {
      expect(status, log).toBe(0);
      expect(new Set(lines(calls, 'WAIT'))).toEqual(new Set(['WAIT free']));
      expect(ran(calls)).toHaveLength(4);
      allUnderItsOwnLock(calls, log, 6);
      free(home);
    });
  });

  it.each([
    ['for a round lock', { lockAfterFirstPart: true }],
    ['for the load', { loadAfterFirstPart: '14.00' }],
  ] as const)('defers the rest at the deadline without having held the lock: %s', (_name, opts) => {
    withNight(opts, ({ status, log, calls, home }) => {
      expect(status, log).toBe(0);
      expect(log).toContain('NIGHTLY-PARTS DEFERRED before tests/a.test.ts#2/2');
      expect(new Set(lines(calls, 'WAIT'))).toEqual(new Set(['WAIT free']));
      allUnderItsOwnLock(calls, log, 3);
      free(home);
    });
  });
});

describe('a public setup report', () => {
  it('names no lock path and no home folder', () => {
    withNight(
      { noClone: 'fail', lock: 'listed', releaseAfter: 120 },
      ({ status, log, calls, home }) => {
        expect(status, log).toBe(2);
        expect(log).toContain('waiting before the night: heavy lock');
        const body = calls.slice(calls.indexOf('BODY'));
        expect(body).toContain('no clone, and it could not be made');
        expect(body).not.toContain('heavy lock');
        expect(body).not.toContain(home);
      },
    );
  });
});
