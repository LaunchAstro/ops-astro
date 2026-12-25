// SPDX-License-Identifier: AGPL-3.0-only
//
// #1452: `POST /api/session/refused`, the page's word that the provider
// refused a password. Each well-formed report is one refused password under its
// address's slot, a signal of its own, and gets the same empty 204, whatever the address and whether or not
// it was counted. The route looks nothing up: this API's database, verifier
// and business lookup throw when touched. Reports are limited: a flood raises
// one alert in 15 minutes, holds a fixed number of slots, and takes nothing from
// another address or from the failures the API saw itself.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { plainAlert } from '../../apps/api/alerts/catalogue.ts';
import { createDetector, type SecuritySignal } from '../../apps/api/alerts/detect.ts';
import { createApi } from '../../apps/api/app.ts';
import { REPORT_SLOTS, reportRoom, slotOf } from '../../apps/api/refused-password-room.ts';
import type { Database } from '../../packages/core-records/src/index.ts';

const OWN_PAGES = {
  'content-type': 'application/json',
  'x-ops-astro-csrf': '1',
  'sec-fetch-site': 'same-origin',
};

function build() {
  const signals: SecuritySignal[] = [];
  const raised: string[] = [];
  const detector = createDetector((kind) => raised.push(kind));
  const touched = vi.fn(() => {
    throw new Error('the report looked something up');
  });
  const api = createApi({
    database: new Proxy({}, { get: touched }) as Database,
    verify: touched,
    resolveBusiness: touched,
    executeRead: touched as never,
    executeCommand: touched as never,
    observe: (signal) => {
      signals.push(signal);
      detector.observe(signal);
    },
  });
  const report = async (body: string, headers: Record<string, string> = OWN_PAGES) => {
    const response = await api.fetch(
      new Request('http://api.test/api/session/refused', { method: 'POST', headers, body }),
    );
    return {
      status: response.status,
      headers: [...response.headers],
      text: await response.text(),
    };
  };
  const say = async (email: string) => await report(JSON.stringify({ email }));
  return { report, say, signals, raised, touched, observe: detector.observe };
}

const refusedOf = (email: string) => ({ kind: 'password-refused', slot: slotOf(email) });
const ALERT = 'refused-passwords';
const QUARTER = 15 * 60_000;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-23T00:00:00Z') });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('a refused password reported by the page', () => {
  it('counts one refused password under the email, trimmed and in lower case, and answers an empty 204', async () => {
    const { say, signals, touched } = build();
    const answer = await say('  Mia@Example.test ');
    expect(answer).toMatchObject({ status: 204, text: '' });
    expect(answer.headers).toContainEqual(['cache-control', 'private, no-store']);
    expect(signals).toEqual([refusedOf('mia@example.test')]);
    expect(touched).not.toHaveBeenCalled();
  });

  it('raises the alert on the fifth report for one address, and not on five addresses once each', async () => {
    const { say, raised } = build();
    for (const n of [1, 2, 3, 4, 5]) await say(`person-${n}@example.test`); // eslint-disable-line no-await-in-loop -- in turn
    expect(raised).toEqual([]);
    for (const _ of [1, 2, 3, 4]) await say('mia@example.test'); // eslint-disable-line no-await-in-loop -- in turn
    expect(raised).toEqual([]);
    await say('MIA@example.test');
    expect(raised).toEqual([ALERT]);
  });
});

describe('what a report may hold and where it comes from', () => {
  it('reads a body of 512 bytes and refuses one of 513', async () => {
    const { report, signals } = build();
    const body = JSON.stringify({ email: 'mia@example.test' });
    expect((await report(body.padEnd(512))).status).toBe(204);
    expect((await report(body.padEnd(513))).status).toBe(400);
    expect(signals).toHaveLength(1);
  });

  it.each([
    ['no JSON', 'mia@example.test'],
    ['an array', '["mia@example.test"]'],
    ['no email', '{}'],
    ['an email that is not text', '{"email":5}'],
    ['an email that is no address', '{"email":"mia"}'],
    ['a password beside it', '{"email":"mia@example.test","password":"x"}'],
  ])('refuses %s and counts nothing', async (_, body) => {
    const { report, signals } = build();
    const answer = await report(body);
    expect(answer.status).toBe(400);
    expect(JSON.parse(answer.text)).toMatchObject({ refused: true, code: 'COMMAND_BODY_INVALID' });
    expect(signals).toEqual([]);
  });

  it.each([
    ['another site', { ...OWN_PAGES, 'sec-fetch-site': 'cross-site' }],
    ['a sibling site', { ...OWN_PAGES, 'sec-fetch-site': 'same-site' }],
    ['a page that sends no header of ours', { 'content-type': 'application/json' }],
  ])('refuses a post from %s and counts nothing', async (_, headers) => {
    const { report, signals } = build();
    const answer = await report('{"email":"mia@example.test"}', headers);
    expect(answer.status).toBe(403);
    expect(JSON.parse(answer.text)).toMatchObject({ code: 'AUTH_CROSS_SITE' });
    expect(signals).toEqual([]);
  });
});

/** `count` reports naming addresses of their own, each once unless `times` says more. */
async function flood(say: (email: string) => Promise<unknown>, count: number, times = 1) {
  for (let time = 0; time < times; time += 1)
    for (let n = 0; n < count; n += 1) await say(`flood-${n}@example.test`); // eslint-disable-line no-await-in-loop -- in turn
}

/** An address whose slot no flood address has. */
const alone = (count: number): string => {
  const taken = new Set(Array.from({ length: count }, (_, n) => slotOf(`flood-${n}@example.test`)));
  const free = Array.from({ length: 5_000 }, (_, n) => `mia-${n}@example.test`);
  const found = free.find((email) => !taken.has(slotOf(email)));
  if (found === undefined) throw new Error('no slot is free');
  return found;
};

describe('the limits on reports', () => {
  it('a flood, one address or many, raises one alert in 15 minutes and one in the next', async () => {
    const { say, raised } = build();
    await flood(say, 1, 200);
    await flood(say, 2_000, 2);
    expect(raised).toEqual([ALERT]);
    vi.advanceTimersByTime(QUARTER - 1);
    await flood(say, 2_000);
    expect(raised).toEqual([ALERT]);
    vi.advanceTimersByTime(1);
    await flood(say, 2_000, 5);
    expect(raised).toEqual([ALERT, ALERT]);
  });

  it('a full slot answers as any other report does', async () => {
    const { say, signals } = build();
    const first = await say('mia@example.test');
    await flood(say, 1, 20);
    for (let n = 0; n < 9; n += 1) expect(await say('mia@example.test')).toEqual(first); // eslint-disable-line no-await-in-loop -- in turn
    expect(
      signals.filter((one) => 'slot' in one && one.slot === slotOf('mia@example.test')),
    ).toHaveLength(5);
  });
});

describe('what the limits leave as it was', () => {
  it('five refusals for one address raise the alert beside a flood naming others', async () => {
    const { say, raised } = build();
    const mia = alone(100);
    await flood(say, 100);
    expect(raised).toEqual([]);
    for (let n = 0; n < 5; n += 1) await say(mia); // eslint-disable-line no-await-in-loop -- in turn
    expect(raised).toEqual([ALERT]);
  });

  it('a guess still going when the quiet time ends raises the next alert', async () => {
    const { say, raised } = build();
    const mia = alone(1);
    await flood(say, 1, 5);
    expect(raised).toEqual([ALERT]);
    vi.advanceTimersByTime(QUARTER - 60_000);
    for (let n = 0; n < 4; n += 1) await say(mia); // eslint-disable-line no-await-in-loop -- in turn
    expect(raised).toEqual([ALERT]);
    vi.advanceTimersByTime(60_000);
    await say(mia);
    expect(raised).toEqual([ALERT, ALERT]);
  });

  it('failures the API saw itself raise their own alert during a flood, as often as before', async () => {
    const { say, raised, observe } = build();
    await flood(say, 2_000, 5);
    raised.length = 0;
    for (let n = 0; n < 10; n += 1)
      observe({ kind: 'sign-in-failed', business: '', person: 'mia@example.test' });
    expect(raised).toEqual(['sign-in-failures', 'sign-in-failures']);
  });

  it('holds a fixed number of slots, and passes no more in the window than each may', () => {
    const room = reportRoom();
    let passed = 0;
    for (let n = 0; n < 50_000; n += 1)
      if (room.take(`flood-${n}@example.test`) !== null) passed += 1;
    expect(room.held()).toBe(REPORT_SLOTS);
    expect(passed).toBe(REPORT_SLOTS * 5);
  });
});

it('only the page’s own alert has a quiet time, whenever a raise is noted', () => {
  // As the forwarder counts: each signal at its row's time, each raise at the pass's.
  const raised: string[] = [];
  const options = { now: () => 0, raisedAt: () => 90_000 };
  const { observe } = createDetector((kind) => raised.push(kind), options);
  observe({ kind: 'authority-changed', business: 'alpha' });
  observe({ kind: 'authority-changed', business: 'bravo' });
  for (const kind of [
    'secret-scan-failed',
    'login-in-two-businesses',
    'renewal-cookie-replayed',
  ] as const) {
    observe({ kind });
    observe({ kind });
  }
  for (let n = 0; n < 10; n += 1) observe({ kind: 'password-refused', slot: 'one' });
  expect(raised).toEqual([
    'authority-changed',
    'authority-changed',
    'secret-scan-failed',
    'secret-scan-failed',
    'login-in-two-businesses',
    'login-in-two-businesses',
    'renewal-cookie-replayed',
    'renewal-cookie-replayed',
    ALERT,
  ]);
});

it('the alert says it is our sign-in page it speaks for', () => {
  expect(plainAlert(ALERT, 'production').text).toContain('on our sign-in page');
});
