// SPDX-License-Identifier: AGPL-3.0-only
//
// #1452: `POST /api/session/refused`, the page's word that the provider
// refused a password. Each well-formed report is one failed sign-in under its
// email and gets the same empty 204, whatever the address and whether or not
// it was counted. The route looks nothing up: this API's database, verifier
// and business lookup throw when touched. What the limit does not cover is
// stated here as it behaves, not as covered.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { plainAlert } from '../../apps/api/alerts/catalogue.ts';
import { createDetector, type SecuritySignal } from '../../apps/api/alerts/detect.ts';
import { createApi } from '../../apps/api/app.ts';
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
  return { report, say, signals, raised, touched };
}

const failed = (person: string) => ({ kind: 'sign-in-failed', business: '', person });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-23T00:00:00Z') });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('a refused password reported by the page', () => {
  it('counts one failed sign-in under the email, trimmed and in lower case, and answers an empty 204', async () => {
    const { say, signals, touched } = build();
    const answer = await say('  Mia@Example.test ');
    expect(answer).toMatchObject({ status: 204, text: '' });
    expect(answer.headers).toContainEqual(['cache-control', 'private, no-store']);
    expect(signals).toEqual([failed('mia@example.test')]);
    expect(touched).not.toHaveBeenCalled();
  });

  it('raises the alert on the fifth report for one address, and not on five addresses once each', async () => {
    const { say, raised } = build();
    for (const n of [1, 2, 3, 4, 5]) await say(`person-${n}@example.test`); // eslint-disable-line no-await-in-loop -- in turn
    expect(raised).toEqual([]);
    for (const _ of [1, 2, 3, 4]) await say('mia@example.test'); // eslint-disable-line no-await-in-loop -- in turn
    expect(raised).toEqual([]);
    await say('MIA@example.test');
    expect(raised).toEqual(['sign-in-failures']);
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

describe('the limit of 60 reports a minute', () => {
  it('drops the 61st behind the same answer, and counts again once a minute has passed', async () => {
    const { say, signals } = build();
    const first = await say('person-0@example.test');
    for (let n = 1; n < 60; n += 1) await say(`person-${n}@example.test`); // eslint-disable-line no-await-in-loop -- in turn
    expect(signals).toHaveLength(60);
    expect(await say('late@example.test')).toEqual(first);
    vi.advanceTimersByTime(59_999);
    expect(await say('late@example.test')).toEqual(first);
    expect(signals).toHaveLength(60);
    vi.advanceTimersByTime(1);
    await say('late@example.test');
    expect(signals).toHaveLength(61);
  });

  it('a flood repeating one address raises the alert itself', async () => {
    const { say, signals, raised } = build();
    for (let n = 0; n < 200; n += 1) await say('mia@example.test'); // eslint-disable-line no-await-in-loop -- in turn
    expect(signals).toHaveLength(60);
    expect(new Set(raised)).toEqual(new Set(['sign-in-failures']));
  });

  it('NOT COVERED: a flood naming many addresses raises no alert, and a real address’s reports past the limit are dropped with none', async () => {
    const { say, signals, raised } = build();
    for (let n = 0; n < 60; n += 1) await say(`person-${n}@example.test`); // eslint-disable-line no-await-in-loop -- in turn
    for (const _ of [1, 2, 3, 4, 5]) await say('mia@example.test'); // eslint-disable-line no-await-in-loop -- in turn
    expect(signals).not.toContainEqual(failed('mia@example.test'));
    expect(raised).toEqual([]);
  });
});

it('the alert says it is our sign-in page it speaks for', () => {
  expect(plainAlert('sign-in-failures', 'production').text).toContain('on our sign-in page');
});
