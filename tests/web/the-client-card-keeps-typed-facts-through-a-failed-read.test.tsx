// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
//
// The client card's facts being typed are held by the client record above its
// read. A live update reads the record again; when that read fails, the card
// gives way to the failure notice, and a good Try again draws it back with the
// pencil still on, every typed box as it was, the save still against the
// revision first read and a lost save's operation id kept. A change of access
// (a new grant key) drops the typing. The contact being typed, the one being
// added and the ids of unanswered contact and tag changes are held the same way
// (#4197, #3902). A server stand-in answers; every name is made up.

import { act } from 'react';
import { afterEach, expect, it } from 'vitest';
import { ClientsScreen } from '../../apps/web/src/screens/Clients.tsx';
import { CLIENT, recordAt, standIn, type Stand } from './client-record-edit-world.tsx';
import { mount, settle, type Mounted } from '../surfaces/mount.tsx';
import { realtimeOn } from '../support/hosted-stand-in.ts';
import { json } from './mp-2-1-support.tsx';
import { held } from './work-log-stand-in.tsx';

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

/** A live update whose read again fails, then a good Try again; `drawn` goes with the card. */
async function failThenRetry(
  page: Mounted,
  stand: Stand,
  reads: { failing: boolean },
  drawn = BOX,
) {
  reads.failing = true;
  await stand.changed(`client:${CLIENT.clientId}`);
  await settle();
  expect(page.host.querySelector(drawn), 'setup: the failed read took the card').toBeNull();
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

const RUTH = '7a3c1f0e-0000-4000-8000-0000000000a1';
const EMAIL = `#contact-${RUTH}-email`;
const NEW_NAME = '#contact-new-name';
const DENTAL = { recordId: '7a3c1f0e-0000-4000-8000-0000000000b1', name: 'Dental' };
const ruth = {
  personId: RUTH,
  name: 'Ruth Park',
  role: null,
  isMain: true,
  email: null,
  phone: null,
  revision: 4,
  lines: [],
};

/** The record with Ruth and one tag, its reads failing when told to and its writes answered by `write`. */
async function withContacts(write: () => Response | Promise<Response>) {
  const reads = { failing: false, contacts: [ruth] as unknown[] };
  realtime = realtimeOn();
  const stand = standIn(
    () =>
      reads.failing ? { ok: true } : { ...recordAt(3), contacts: reads.contacts, tags: [DENTAL] },
    write,
    realtime.fake,
    write,
  );
  const page = await mount(<ClientsScreen client={stand.client} grantKey="alpha:ada" />);
  live.push(page);
  await settle();
  await page.click(`[aria-label="Open ${CLIENT.name}'s record"]`);
  await settle();
  await stand.joined();
  const sentTo = (path: string) =>
    stand.sent.filter((each) => each.path.endsWith(path)).map((each) => each.body);
  const value = (selector: string) => page.host.querySelector<HTMLInputElement>(selector)?.value;
  const typeEmail = async () => {
    await page.click(`[data-contact-chip="${RUTH}"]`);
    await page.click('[data-contact-edit]');
    await page.type(EMAIL, 'ruth@example.test');
  };
  return { page, stand, reads, sentTo, value, typeEmail };
}

const lostThenStored = () => {
  let asked = 0;
  return () =>
    (asked += 1) === 1 ? new Response('{}', { status: 503 }) : json({ ok: true, recordId: RUTH });
};

it('a contact being typed is still there after a failed read, at the revision it was opened on', async () => {
  const at = await withContacts(() => json({ ok: true, recordId: RUTH }));
  await at.typeEmail();
  // Somebody else saves Ruth while the read fails: the edit still answers for what it opened on.
  at.reads.contacts = [{ ...ruth, phone: '07 4771 9999', revision: 5 }];
  await failThenRetry(at.page, at.stand, at.reads, EMAIL);
  expect(at.value(EMAIL)).toBe('ruth@example.test');
  expect(at.page.find('[data-contact-changed]')?.textContent).toContain('07 4771 9999');
  expect(at.sentTo('/record/update')).toEqual([]);
  await at.page.click('[data-contact-done]');
  await settle();
  expect(at.sentTo('/record/update')).toEqual([
    expect.objectContaining({ expectedRevision: 4, fields: { email: 'ruth@example.test' } }),
  ]);
});

it('a contact being added is still there, and its lost create is sent again as the same one', async () => {
  const at = await withContacts(lostThenStored());
  await at.page.click('[data-contact-add]');
  await at.page.type(NEW_NAME, 'Mo Diaz');
  await at.page.click('[data-contact-save]');
  await settle();
  await failThenRetry(at.page, at.stand, at.reads, NEW_NAME);
  expect(at.value(NEW_NAME)).toBe('Mo Diaz');
  await at.page.click('[data-contact-save]');
  await settle();
  const creates = at.sentTo('/record/create');
  expect(creates).toHaveLength(2);
  expect(creates[1]).toStrictEqual(creates[0]);
  expect(at.value(NEW_NAME)).toBeUndefined();
});

it('a contact stored while the failure notice shows is not offered to be saved again', async () => {
  const answer = held();
  const at = await withContacts(() => answer.response);
  await at.page.click('[data-contact-add]');
  await at.page.type(NEW_NAME, 'Mo Diaz');
  await at.page.click('[data-contact-save]');
  at.reads.failing = true;
  await at.stand.changed(`client:${CLIENT.clientId}`);
  await settle();
  expect(at.page.host.querySelector(RETRY), 'setup: the failure notice shows').not.toBeNull();
  at.reads.failing = false;
  await act(() => answer.release({ ok: true, recordId: RUTH }));
  await settle();
  expect(at.page.find('[data-contact-add]')).not.toBeNull();
  expect(at.value(NEW_NAME)).toBeUndefined();
  expect(at.sentTo('/record/create')).toHaveLength(1);
});

it('a tag change whose answer was lost is sent again as the same one after a failed read', async () => {
  const at = await withContacts(lostThenStored());
  const remove = `[data-client-tags] [aria-label="Remove the tag ${DENTAL.name}"]`;
  await at.page.click(EDIT);
  await at.page.click(remove);
  await settle();
  await failThenRetry(at.page, at.stand, at.reads, remove);
  await at.page.click(remove);
  await settle();
  const sent = at.sentTo('/record/unlink');
  expect(sent).toHaveLength(2);
  expect(sent[1]).toStrictEqual(sent[0]);
});

it('a contact unlinked while the read failed opens no boxes again when it is linked back', async () => {
  const at = await withContacts(() => json({ ok: true, recordId: RUTH }));
  await at.typeEmail();
  at.reads.contacts = [];
  await failThenRetry(at.page, at.stand, at.reads, EMAIL);
  expect(at.value(EMAIL)).toBeUndefined();
  at.reads.contacts = [ruth];
  await at.stand.changed(`client:${CLIENT.clientId}`);
  await settle();
  expect(at.page.find(`[data-contact="${RUTH}"]`)).not.toBeNull();
  expect(at.value(EMAIL)).toBeUndefined();
  expect(at.sentTo('/record/update')).toEqual([]);
});
