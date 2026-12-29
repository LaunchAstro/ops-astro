// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
//
// The open client card while its parts read again (#3931). A part that could not be read keeps
// its error and Try again drawn while it is tried again, and a refusal still takes it away. The
// count of open tasks stays drawn while a save on the card reads it again, and a change to the
// reader's inbox alone does not read it. A server stand-in answers; every name is made up.

import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { FLOOR_MS } from '../../apps/web/src/data/live.ts';
import { PACE_MS } from '../../apps/web/src/data/live-signals.ts';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { hostedStandIn, realtimeOn } from '../support/hosted-stand-in.ts';
import { settle, type Mounted } from '../surfaces/mount.tsx';
import { CLIENT, MERIDIAN, TODOS, openCard, recordAt } from './client-card-world.tsx';
import { json } from './mp-2-1-support.tsx';

const VOICE = '[data-brand-voice]';
const WEBSITE = '[data-website-answers]';
const COUNT = '[data-open-count]';

let realtime: ReturnType<typeof realtimeOn>;
beforeEach(() => {
  realtime = realtimeOn();
});
afterEach(() => {
  realtime.stop();
});

const pass = async (ms: number): Promise<void> => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
  await settle();
};

/** The card open: both questionnaires down, three open tasks, `now` read at each call. */
async function opened() {
  const now: { forms: 'down' | 'refused' | 'never'; tasks: 'held' | 'never' } = {
    forms: 'down',
    tasks: 'held',
  };
  let revision = 3;
  let tasks = 0;
  const forms = async (): Promise<Response> => {
    if (now.forms === 'never') return await new Promise<never>(() => {});
    if (now.forms === 'down') return json({}, 503);
    return json({ refused: true, code: 'SCOPE_NOT_GRANTED', names: [], fixes: [] }, 403);
  };
  const hosted = hostedStandIn(async (url) => {
    const { pathname } = new URL(String(url));
    if (pathname.endsWith('/client/list'))
      return json({ ok: true, clients: [{ ...CLIENT, industry: 'Dental' }] });
    if (pathname.endsWith('/record/get')) return json(recordAt(revision, MERIDIAN));
    if (pathname.endsWith('/record/update')) {
      revision += 1;
      return json({ ok: true, recordId: CLIENT.clientId, revision });
    }
    if (pathname.endsWith('/questionnaire/get')) return await forms();
    if (!pathname.endsWith('/task/todos')) return json({}, 404);
    tasks += 1;
    if (now.tasks === 'never') return await new Promise<never>(() => {});
    return json({ ok: true, todos: TODOS });
  }, realtime.fake);
  const client = new OperationsClient({
    origin: 'http://api.test',
    businessKey: 'alpha',
    signedIn: true,
    fetch: hosted.fetch,
  });
  const page = await openCard({ client, sent: [], ...hosted }, []);
  await hosted.joined();
  await pass(PACE_MS);
  /** One signal on the channel whose topic holds `name`, and the pacing it waits out. */
  const signal = async (name: string, kind: 'changed' | 'inbox'): Promise<void> => {
    const channel = realtime.fake.joins.find((join) => join.topic.includes(name));
    expect(channel, `setup: ${name} is joined`).toBeDefined();
    realtime.fake.broadcast(channel!.topic, kind);
    await pass(PACE_MS);
  };
  return { page, now, signal, tasksRead: () => tasks };
}
const canRetry = (page: Mounted, part: string): boolean =>
  page.find(`${part} [data-outcome="unavailable"] button`) !== null;

it.each([VOICE, WEBSITE])('%s keeps its error and Try again while tried again', async (part) => {
  const { page, now } = await opened();
  expect(canRetry(page, part)).toBe(true);
  now.forms = 'never';
  await pass(FLOOR_MS);
  expect(canRetry(page, part)).toBe(true);
});

it.each([VOICE, WEBSITE])('%s goes when the retry after an outage is refused', async (part) => {
  const { page, now } = await opened();
  expect(page.host.querySelector(part)).not.toBeNull();
  now.forms = 'refused';
  await pass(FLOOR_MS);
  expect(page.host.querySelector(part)).toBeNull();
});

it('the count of open tasks stays drawn while a save on the card reads it again', async () => {
  const { page, now, tasksRead } = await opened();
  expect(page.host.querySelector(COUNT)?.textContent).toBe('3');
  const before = tasksRead();
  now.tasks = 'never';
  await page.click(`[aria-label="Edit ${CLIENT.name}'s facts"]`);
  await page.type('#client-field-industry', 'Physiotherapy');
  await page.click('[data-client-edit] button[type="submit"]');
  await settle();
  await settle();
  expect(tasksRead()).toBe(before + 1);
  expect(page.host.querySelector(COUNT)?.textContent).toBe('3');
});

it('a change to the inbox alone does not read the tasks, and one to the board does', async () => {
  const { signal, tasksRead } = await opened();
  const before = tasksRead();
  await signal(':person:', 'inbox');
  expect(tasksRead()).toBe(before);
  await signal(':board', 'changed');
  expect(tasksRead()).toBe(before + 1);
});
