// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
//
// The client card's facts being typed are held by the client record above its
// read. A live update reads the record again; when that read fails, the card
// gives way to the failure notice, and a good Try again draws it back with the
// pencil still on, every typed box as it was, the save still against the
// revision first read and a lost save's operation id kept. A change of access
// (a new grant key) drops the typing. A server stand-in answers; every name is
// made up.

import { afterEach, expect, it } from 'vitest';
import { ClientsScreen } from '../../apps/web/src/screens/Clients.tsx';
import { CLIENT, recordAt, standIn, type Stand } from './client-record-edit-world.tsx';
import { mount, settle, type Mounted } from '../surfaces/mount.tsx';
import { realtimeOn } from '../support/hosted-stand-in.ts';

const EDIT = `[aria-label="Edit ${CLIENT.name}'s facts"]`;
const MORE = '.clcard__more > button';
const BOX = '#client-field-referral_partner';
const SAVE = '[data-client-edit] button[type="submit"]';
const RETRY = '.readstate[data-outcome="unavailable"] button';

const live: Mounted[] = [];
let realtime: ReturnType<typeof realtimeOn> | undefined;
afterEach(async () => {
  for (const page of live.splice(0)) {
    // eslint-disable-next-line no-await-in-loop -- one act() scope at a time
    await page.unmount();
  }
  realtime?.stop();
  realtime = undefined;
});

/** The record read answers as `reads.failing` says: the record, or an answer the card cannot read. */
function failingStand(update?: () => Response): { stand: Stand; reads: { failing: boolean } } {
  const reads = { failing: false };
  realtime = realtimeOn();
  const stand = standIn(
    () => (reads.failing ? { ok: true } : recordAt(3, { referral_partner: 'First value' })),
    update,
    realtime.fake,
  );
  return { stand, reads };
}

async function editing(stand: Stand, grantKey = 'alpha:ada'): Promise<Mounted> {
  const page = await mount(<ClientsScreen client={stand.client} grantKey={grantKey} />);
  live.push(page);
  await settle();
  await page.click(`[aria-label="Open ${CLIENT.name}'s record"]`);
  await settle();
  await stand.joined();
  // The box's fact is one of those under More details, folded until it is opened.
  await page.click(MORE);
  await page.click(EDIT);
  await page.type(BOX, 'Typed, not yet saved');
  return page;
}

/** A live update whose read again fails, then a good Try again. */
async function failThenRetry(page: Mounted, stand: Stand, reads: { failing: boolean }) {
  reads.failing = true;
  await stand.changed(`client:${CLIENT.clientId}`);
  await settle();
  expect(page.host.querySelector(BOX), 'setup: the failed read took the card').toBeNull();
  expect(
    page.host.querySelector(RETRY),
    'setup: the failure notice offers Try again',
  ).not.toBeNull();
  reads.failing = false;
  await page.click(RETRY);
  await settle();
}

const updates = (stand: Stand) => stand.sent.filter((each) => each.path.endsWith('/record/update'));

it('typed facts are still there after a failed background read and a good Try again', async () => {
  const { stand, reads } = failingStand();
  const page = await editing(stand);
  await failThenRetry(page, stand, reads);

  expect((page.host.querySelector(BOX) as HTMLInputElement | null)?.value).toBe(
    'Typed, not yet saved',
  );
  await page.click(SAVE);
  await settle();
  expect(updates(stand).map((each) => each.body['expectedRevision'])).toEqual([3]);
  expect(updates(stand)[0]?.body['fields']).toMatchObject({
    referral_partner: 'Typed, not yet saved',
  });
});

it('a lost save keeps its operation id through a failed read and Try again', async () => {
  const { stand, reads } = failingStand(() => new Response('{}', { status: 503 }));
  const page = await editing(stand);
  await page.click(SAVE);
  await settle();
  await failThenRetry(page, stand, reads);

  await page.click(SAVE);
  await settle();
  const sent = updates(stand);
  expect(sent).toHaveLength(2);
  expect(sent[1]?.body['operationId']).toBe(sent[0]?.body['operationId']);
});

it('a change of access drops the typed facts', async () => {
  const { stand } = failingStand();
  const page = await editing(stand);
  await page.render(<ClientsScreen client={stand.client} grantKey="alpha:other" />);
  await settle();
  await page.click(`[aria-label="Open ${CLIENT.name}'s record"]`);
  await settle();
  expect(page.host.querySelector(BOX)).toBeNull();
  expect(page.text()).not.toContain('Typed, not yet saved');
  // The pencil pressed again starts from the stored fact, not from the typing.
  await page.click(MORE);
  await page.click(EDIT);
  expect((page.host.querySelector(BOX) as HTMLInputElement | null)?.value).toBe('First value');
});
