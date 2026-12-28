// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite conformance: #716: the browser's preference saves over the composed API: a save that reaches the server after its answer was lost never replaces the later acknowledged choice, with exactly two requests sent.
//
// #716: the browser's saves over the composed API. Dark is sent and its answer
// is lost before the request has reached the server; Light is chosen after it
// and acknowledged; then Dark arrives. The two requests are all that is sent,
// so only the order they carry can keep Light. A retry of one save carries the
// order it first left with, and two sign-ins of one page share one count.

import { expect, it } from 'vitest';
import { savePreference } from '../../apps/web/src/data/preference-saves.ts';
import { nextRequest, type Tag } from '../../apps/web/src/data/owned.ts';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { availabilitySaver } from '../../apps/web/src/screens/team/availability-saves.ts';
import { tabOwnerGeneration } from '../../apps/web/src/session/token.ts';
import { SAVE_ORDER_HEADER, saveOrderOf } from '../../packages/core-wire/src/index.ts';
import { adaToken, call, read, usePreferencesWorld } from '../api/preferences-world.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';

const serverUrl = databaseUrlFromEnvironment();
if (serverUrl !== undefined) usePreferencesWorld('oa716web');

interface Sent {
  readonly body: Record<string, unknown>;
  readonly order: string | null;
}

/** A sign-in's client whose every POST goes to `answer`, body and order beside it. */
const client = (answer: (sent: Sent) => Promise<Response>): OperationsClient =>
  new OperationsClient({
    origin: '',
    businessKey: 'alpha',
    signedIn: true,
    fetch: async (_url, init) =>
      await answer({
        body: JSON.parse(String(init?.body)) as Record<string, unknown>,
        order: new Headers(init?.headers).get(SAVE_ORDER_HEADER),
      }),
  });

const tag = (person: string): Tag => ({
  business: 'alpha',
  person,
  request: nextRequest(),
  tab: tabOwnerGeneration(),
});

const applied = (): Response => Response.json({ recordId: null, revision: null, detail: {} });
const lost = (): Response => new Response('lost answer', { status: 503 });

/** The save as the server gets it, whenever that is. */
const arrives = async ({ body, order }: Sent): Promise<Response> => {
  const headers = order === null ? {} : { [SAVE_ORDER_HEADER]: order };
  const answer = await call('preference.save', body, adaToken, { headers });
  return Response.json(answer.body, { status: answer.status });
};

it.skipIf(serverUrl === undefined)(
  'a save that arrives after its answer was lost leaves the later acknowledged choice',
  async () => {
    const sent: Sent[] = [];
    const page = client(async (save) => {
      sent.push(save);
      return sent.length === 1 ? lost() : await arrives(save);
    });
    const person = 'alpha:ada:716-lost';
    const dark = await savePreference(page, 'appearance', 'dark', tag(person));
    expect(dark).toMatchObject({ unavailable: true });
    const light = await savePreference(page, 'appearance', 'light', tag(person));
    expect(light).toMatchObject({ ok: true });
    expect((await read(adaToken))['appearance']).toBe('light');

    const [late] = sent;
    if (late === undefined) throw new Error('Dark was never sent');
    expect((await arrives(late)).status).toBe(200);
    expect((await read(adaToken))['appearance']).toBe('light');
    expect(sent.map(({ body }) => body['value'])).toStrictEqual(['dark', 'light']);
  },
);

it('a retry carries the order its save first left with, and a new choice a later one', async () => {
  const sent: Sent[] = [];
  const page = client(async (save) => {
    sent.push(save);
    return await Promise.resolve(sent.length === 1 ? lost() : applied());
  });
  const person = 'alpha:ada:716-retry';
  await savePreference(page, 'appearance', 'dark', tag(person));
  await savePreference(page, 'appearance', 'dark', tag(person));
  await savePreference(page, 'appearance', 'light', tag(person));
  const [first, retry, next] = sent;
  expect([retry?.body, retry?.order]).toStrictEqual([first?.body, first?.order]);
  const [a, b] = [saveOrderOf(first?.order), saveOrderOf(next?.order)];
  expect(b?.page).toBe(a?.page);
  expect(b?.count).toBeGreaterThan(a?.count ?? Number.NaN);
});

it('two sign-ins of one page share one count, across preferences and availability', async () => {
  const orders: (string | null)[] = [];
  const signIn = (): OperationsClient =>
    client(async ({ order }) => {
      orders.push(order);
      return await Promise.resolve(applied());
    });
  const person = 'alpha:ada:716-two';
  await savePreference(signIn(), 'appearance', 'dark', tag(person));
  await savePreference(signIn(), 'rail.width', 300, tag(person));
  await new Promise<void>((resolve) => {
    availabilitySaver()(signIn(), person, { away: true, reason: 'Lunch' }, () => resolve());
  });
  const read3 = orders.map((order) => saveOrderOf(order));
  expect(new Set(read3.map((order) => order?.page)).size).toBe(1);
  const counts = read3.map((order) => order?.count ?? Number.NaN);
  expect(counts).toHaveLength(3);
  expect(counts).toStrictEqual([...new Set(counts)].toSorted((x, y) => x - y));
});
