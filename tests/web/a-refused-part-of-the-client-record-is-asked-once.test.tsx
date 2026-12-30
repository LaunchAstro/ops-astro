// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
//
// The parts of an open client record that read beside it (#3998): the client's login, the brand
// voice and the team's names. The server refuses a part to a teammate without its right, counts
// each refusal and writes it to the audit, so a refused part is not asked for again while the
// record stays open, though the rest is. "Too busy" and an outage say nothing of the person and
// are asked again. A server stand-in answers; every name is made up.

import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FLOOR_MS } from '../../apps/web/src/data/live.ts';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { hostedStandIn, realtimeOn } from '../support/hosted-stand-in.ts';
import { settle } from '../surfaces/mount.tsx';
import { CLIENT, openCard, recordAt } from './client-card-world.tsx';
import { loginOf } from './client-login-world.tsx';
import { json } from './mp-2-1-support.tsx';

const LOGIN = '/client_login/get';
const VOICE = '/questionnaire/get';
const TEAM = '/team/list';
const RECORD = '/record/get';

const VOICE_ANSWER = {
  ok: true,
  questionnaire: {
    clientId: CLIENT.clientId,
    version: 'made-up',
    archived: false,
    recordId: null,
    answers: {},
    shows: [],
    followups: [],
    progress: { sections: [], answered: 0, total: 0, required: 0, remaining: 0, ready: false },
    submissions: [],
    history: {},
  },
};
/** What each part answers a reader who holds its right, and where the record then draws it. */
const HELD: Readonly<Record<string, object>> = {
  [LOGIN]: loginOf('pending'),
  [VOICE]: VOICE_ANSWER,
  [TEAM]: { ok: true, you: 'p-ada', people: [] },
};
const DRAWN: Readonly<Record<string, string>> = {
  [LOGIN]: '[data-login-holder]',
  // The answer itself: an outage draws the section too, to say so.
  [VOICE]: '[data-brand-voice-empty]',
};

type Fate = 'held' | 'refused' | 'busy' | 'down';
let realtime: ReturnType<typeof realtimeOn>;
beforeEach(() => {
  realtime = realtimeOn();
});
afterEach(() => {
  realtime.stop();
});

/** Three turns of the refresh every page falls back on. */
const turns = async (): Promise<void> => {
  for (let turn = 0; turn < 3; turn += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one turn after another
    await act(async () => {
      await vi.advanceTimersByTimeAsync(FLOOR_MS);
    });
    // oxlint-disable-next-line no-await-in-loop -- as above
    await settle();
  }
};

/** The record open over a live channel, each part answered as `fates` says at the time. */
async function opened(first: Readonly<Record<string, Fate>>) {
  const fates: Record<string, Fate> = { ...first };
  const sent: string[] = [];
  const answer = (path: string, website: boolean): Response => {
    if (path.endsWith('/client/list'))
      return json({ ok: true, clients: [{ ...CLIENT, industry: 'Dental' }] });
    if (path.endsWith(RECORD)) return json(recordAt(3));
    const part = website ? undefined : Object.keys(HELD).find((each) => path.endsWith(each));
    if (part === undefined) return json({}, 404);
    const fate = fates[part] ?? 'held';
    if (fate === 'held') return json(HELD[part]);
    if (fate === 'down') return json({}, 503);
    const code = fate === 'busy' ? 'QUOTA_EXCEEDED' : 'SCOPE_NOT_GRANTED';
    return json({ refused: true, code, names: [], fixes: [] }, fate === 'busy' ? 429 : 403);
  };
  const hosted = hostedStandIn(async (url, init) => {
    const { pathname } = new URL(String(url));
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    const website = body['form'] !== undefined;
    if (!website) sent.push(pathname);
    return await Promise.resolve(answer(pathname, website));
  }, realtime.fake);
  const client = new OperationsClient({
    origin: 'http://api.test',
    businessKey: 'alpha',
    signedIn: true,
    fetch: hosted.fetch,
  });
  const page = await openCard({ client, sent: [], ...hosted }, []);
  await hosted.joined();
  await settle();
  const asked = (part: string) => sent.filter((path) => path.endsWith(part)).length;
  return { page, fates, asked, turns, drawn: (part: string) => page.find(DRAWN[part]!) !== null };
}

describe('a part of the open client record the server refuses', () => {
  it.each([LOGIN, VOICE, TEAM])('%s is asked for once, and the rest goes on', async (part) => {
    const record = await opened({ [part]: 'refused' });
    const others = [LOGIN, VOICE, TEAM, RECORD].filter((each) => each !== part);
    expect(record.asked(part)).toBe(1);
    const before = others.map((each) => record.asked(each));
    await record.turns();
    expect(record.asked(part)).toBe(1);
    for (const [at, each] of others.entries())
      expect(record.asked(each), each).toBeGreaterThanOrEqual(before[at]! + 3);
  });

  it.each([LOGIN, VOICE])('%s goes when its right is taken away, and is left', async (part) => {
    const record = await opened({});
    expect(record.drawn(part), 'setup: the part is drawn').toBe(true);
    record.fates[part] = 'refused';
    await record.turns();
    expect(record.drawn(part)).toBe(false);
    const asked = record.asked(part);
    await record.turns();
    expect(record.asked(part)).toBe(asked);
  });

  it.each([
    { part: LOGIN, fate: 'busy' },
    { part: LOGIN, fate: 'down' },
    { part: VOICE, fate: 'busy' },
    { part: VOICE, fate: 'down' },
  ] as const)('$part answered "$fate" is asked again and drawn', async ({ part, fate }) => {
    const record = await opened({ [part]: fate });
    expect(record.drawn(part)).toBe(false);
    record.fates[part] = 'held';
    await record.turns();
    expect(record.drawn(part)).toBe(true);
  });
});
