// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, expect, it, vi } from 'vitest';
import {
  shiftWeek,
  weekStarting,
  weekWindow,
} from '../../apps/web/src/screens/projects/my-time-week.ts';

afterEach(() => {
  vi.unstubAllEnvs();
});

const santiagoWeek = {
  since: '2026-08-31T04:00:00.000Z',
  until: '2026-09-07T03:00:00.000Z',
};

it('keeps Monday midnight when Santiago skips Sunday midnight', () => {
  vi.stubEnv('TZ', 'America/Santiago');
  const sunday = new Date('2026-09-06T12:00:00-03:00');
  expect(weekWindow(weekStarting(sunday))).toStrictEqual(santiagoWeek);
});

it('opens the same Santiago week every day through its last millisecond', () => {
  vi.stubEnv('TZ', 'America/Santiago');
  for (const instant of [
    santiagoWeek.since,
    '2026-09-01T12:00:00-04:00',
    '2026-09-02T12:00:00-04:00',
    '2026-09-03T12:00:00-04:00',
    '2026-09-04T12:00:00-04:00',
    '2026-09-05T23:59:59.999-04:00',
    '2026-09-06T01:00:00-03:00',
    '2026-09-06T23:59:59.999-03:00',
  ]) {
    expect(weekWindow(weekStarting(new Date(instant)))).toStrictEqual(santiagoWeek);
  }
  expect(weekStarting(new Date(santiagoWeek.until)).toISOString()).toBe(santiagoWeek.until);
});

it.each([
  {
    zone: 'Australia/Brisbane',
    at: '2027-01-03T23:59:59.999+10:00',
    since: '2026-12-27T14:00:00.000Z',
    until: '2027-01-03T14:00:00.000Z',
    hours: 168,
  },
  {
    zone: 'Australia/Sydney',
    at: '2026-04-05T02:30:00+11:00',
    since: '2026-03-29T13:00:00.000Z',
    until: '2026-04-05T14:00:00.000Z',
    hours: 169,
  },
  {
    zone: 'Australia/Sydney',
    at: '2026-04-05T02:30:00+10:00',
    since: '2026-03-29T13:00:00.000Z',
    until: '2026-04-05T14:00:00.000Z',
    hours: 169,
  },
  {
    zone: 'Australia/Sydney',
    at: '2026-10-04T03:00:00+11:00',
    since: '2026-09-27T14:00:00.000Z',
    until: '2026-10-04T13:00:00.000Z',
    hours: 167,
  },
])('opens a $hours hour week in $zone at $at', ({ zone, at, since, until, hours }) => {
  vi.stubEnv('TZ', zone);
  const week = weekWindow(weekStarting(new Date(at)));
  expect(week).toStrictEqual({ since, until });
  expect(Date.parse(week.until) - Date.parse(week.since)).toBe(hours * 3_600_000);
});

it('assigns starts to exactly one Santiago week at both Monday boundaries', () => {
  vi.stubEnv('TZ', 'America/Santiago');
  const monday = weekStarting(new Date('2026-09-06T12:00:00-03:00'));
  const before = '2026-08-31T03:59:59.999Z';
  const early = '2026-08-31T04:30:00.000Z';
  const starts = [before, santiagoWeek.since, early, santiagoWeek.until];
  const weeks = [-1, 0, 1].map((offset) => {
    const { since, until } = weekWindow(shiftWeek(monday, offset));
    return starts.filter((at) => since <= at && at < until);
  });
  expect(weeks).toStrictEqual([[before], [santiagoWeek.since, early], [santiagoWeek.until]]);
});
