// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
//
// A client record shows its contacts (CS-7.10, CS-7.11, CS-7.12; MP-7-9): the
// record view lists them as `record.get` answers, the main one first, and
// their card's writes go through the record view's own operations client,
// each with its operation id. After an applied write the record reads again,
// so the list is the server's. An archived client's contacts read with no
// control, and a business or person switch drops them from the screen. A
// server stand-in answers; every name is made up.

import { describe, expect, it } from 'vitest';
import { ClientsScreen } from '../../apps/web/src/screens/Clients.tsx';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { mount, settle, type Mounted } from '../surfaces/mount.tsx';
import { json } from './mp-2-1-support.tsx';
import { standIn as liveStandIn } from './client-record-edit-world.tsx';
import { realtimeOn } from '../support/hosted-stand-in.ts';

const CLIENT = { clientId: '7a3c1f0e-0000-4000-8000-000000000001', name: 'Harbour Physio' };
const RUTH = '7a3c1f0e-0000-4000-8000-0000000000a1';
const LEE = '7a3c1f0e-0000-4000-8000-0000000000a2';
const MO = '7a3c1f0e-0000-4000-8000-0000000000a3';

const contact = (personId: string, name: string, isMain = false) => ({
  personId,
  name,
  role: null,
  isMain,
  email: null,
  phone: null,
  revision: 1,
  startedAt: '2026-12-01T00:00:00.000Z',
  lines: [
    { key: 'job_title', label: 'Job title', value: null },
    { key: 'how_to_reach', label: 'How to reach them', value: null },
    { key: 'photo', label: 'Photo', value: null },
  ],
});

function recordWith(contacts: readonly unknown[], archived = false) {
  return {
    ok: true,
    record: {
      recordId: CLIENT.clientId,
      name: CLIENT.name,
      revision: 2,
      archived,
      fields: [{ key: 'abn', label: 'ABN', format: 'abn', value: null }],
    },
    contacts,
    services: [],
  };
}

interface Stand {
  readonly client: OperationsClient;
  readonly sent: { readonly path: string; readonly body: Record<string, unknown> }[];
}

/** A server: one client, its record and contacts, and each contact write applied. */
function standIn(record: () => unknown): Stand {
  const sent: Stand['sent'] = [];
  const client = new OperationsClient({
    origin: 'http://api.test',
    businessKey: 'alpha',
    signedIn: true,
    fetch: (url, init) => {
      const path = new URL(String(url)).pathname;
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      sent.push({ path, body });
      const answer = path.endsWith('/client/list')
        ? json({ ok: true, clients: [CLIENT] })
        : path.endsWith('/record/get')
          ? json(record())
          : path.endsWith('/team/list')
            ? json({ ok: true, people: [] })
            : path.endsWith('/record/create')
              ? json({ ok: true, recordId: MO, revision: 1 })
              : new Response('{}', { status: 404 });
      return Promise.resolve(answer);
    },
  });
  return { client, sent };
}

async function opened(stand: Stand): Promise<Mounted> {
  const page = await mount(<ClientsScreen client={stand.client} grantKey="alpha:ada" />);
  await settle();
  await page.click(`[aria-label="Open ${CLIENT.name}'s record"]`);
  await settle();
  return page;
}

const contactRows = (page: Mounted): (string | undefined)[] =>
  page
    .all('[data-client-record] [data-contact-chip]')
    .map((row) => (row as HTMLElement).dataset['contactChip']);

const reads = (stand: Stand): number =>
  stand.sent.filter((each) => each.path.endsWith('/record/get')).length;

async function listsContacts(): Promise<void> {
  const page = await opened(
    standIn(() => recordWith([contact(RUTH, 'Ruth Park', true), contact(LEE, 'Lee Wong')])),
  );
  expect(contactRows(page)).toEqual([RUTH, LEE]);
  await page.click(`[data-contact-chip="${RUTH}"]`);
  expect(page.find(`[data-contact="${RUTH}"] [data-main]`)?.textContent).toContain('main contact');
}

async function addsThroughTheRecord(): Promise<void> {
  let contacts = [contact(RUTH, 'Ruth Park', true)];
  const stand = standIn(() => recordWith(contacts));
  const page = await opened(stand);
  const before = reads(stand);
  contacts = [...contacts, contact(MO, 'Mo Diaz')];
  await page.click('[data-client-record] [data-contact-add]');
  await page.type('#contact-new-name', 'Mo Diaz');
  await page.click('[data-client-record] [data-contact-save]');
  await settle();
  const creates = stand.sent.filter((each) => each.path.endsWith('/record/create'));
  expect(creates).toHaveLength(1);
  expect(creates[0]?.body).toMatchObject({
    type: 'person',
    clientRecordId: CLIENT.clientId,
    fields: { name: 'Mo Diaz' },
  });
  expect(typeof creates[0]?.body['operationId']).toBe('string');
  expect(reads(stand)).toBe(before + 1);
  expect(contactRows(page)).toEqual([RUTH, MO]);
}

async function archivedReadsOnly(): Promise<void> {
  const page = await opened(standIn(() => recordWith([contact(RUTH, 'Ruth Park', true)], true)));
  expect(contactRows(page)).toEqual([RUTH]);
  await page.click(`[data-contact-chip="${RUTH}"]`);
  expect(page.find(`[data-contact="${RUTH}"]`)?.textContent).toContain('Ruth Park');
  expect(page.find('[data-contact-add]')).toBeNull();
  expect(page.find('[data-contact-edit]')).toBeNull();
  expect(page.find('[data-contact-remove]')).toBeNull();
}

async function switchDrops(): Promise<void> {
  const stand = standIn(() => recordWith([contact(RUTH, 'Ruth Park', true)]));
  const page = await opened(stand);
  expect(page.text()).toContain('Ruth Park');
  await page.render(<ClientsScreen client={stand.client} grantKey="bravo:bea" />);
  expect(page.find('[data-contact]')).toBeNull();
  expect(page.text()).not.toContain('Ruth Park');
}

async function noListUnreadable(): Promise<void> {
  const page = await opened(
    standIn(() => {
      const { contacts: _dropped, ...rest } = recordWith([]);
      return rest;
    }),
  );
  expect(page.text()).toContain('could not read');
  expect(page.find('[data-client-facts]')).toBeNull();
}

const EMAIL = `#contact-${RUTH}-email`;

/** The record open over a hosted tab's live channel, with Ruth's email being typed. */
async function editingLive() {
  const realtime = realtimeOn();
  let held = recordWith([contact(RUTH, 'Ruth Park', true), contact(LEE, 'Lee Wong')]);
  const stand = liveStandIn(
    () => held,
    () => json({ ok: true, recordId: RUTH, revision: 2 }),
    realtime.fake,
  );
  const page = await opened(stand);
  await stand.joined();
  await page.click(`[data-contact-chip="${RUTH}"]`);
  await page.click('[data-contact-edit]');
  await page.type(EMAIL, 'ruth@example.test');
  return {
    page,
    stand,
    typed: () => page.host.querySelector<HTMLInputElement>(EMAIL)?.value,
    updates: () => stand.sent.filter((each) => each.path.endsWith('/record/update')),
    /** Another session's save, heard on the client's own topic. */
    elsewhere: async (next: typeof held) => {
      held = next;
      await stand.changed(`client:${CLIENT.clientId}`);
      await settle();
    },
    end: async () => {
      await page.unmount();
      realtime.stop();
    },
  };
}

async function newerPhoneArrives(): Promise<void> {
  const at = await editingLive();
  try {
    const before = reads(at.stand);
    const newer = { ...contact(RUTH, 'Ruth Park', true), phone: '07 4771 9999', revision: 2 };
    await at.elsewhere(recordWith([newer, contact(LEE, 'Lee Wong')]));
    expect(reads(at.stand)).toBe(before + 1);
    expect(at.typed()).toBe('ruth@example.test');
    expect(at.page.find('[data-contact-changed]')?.textContent).toContain('07 4771 9999');
    expect(at.updates()).toEqual([]);
    await at.page.click('[data-contact-done]');
    await settle();
    expect(at.updates()).toHaveLength(1);
    expect(at.updates()[0]?.body).toMatchObject({ recordId: RUTH, expectedRevision: 1 });
    expect(at.updates()[0]?.body['fields']).toStrictEqual({ email: 'ruth@example.test' });
  } finally {
    await at.end();
  }
}

async function withdrawnLive(taken: ReturnType<typeof recordWith>, after?: string): Promise<void> {
  const at = await editingLive();
  try {
    await at.elsewhere(taken);
    expect(at.typed()).toBeUndefined();
    await at.elsewhere(recordWith([contact(RUTH, 'Ruth Park', true)]));
    expect(at.typed()).toBe(after);
    expect(at.updates()).toEqual([]);
  } finally {
    await at.end();
  }
}

async function ownerChangeWithdraws(): Promise<void> {
  const at = await editingLive();
  try {
    await at.page.render(<ClientsScreen client={at.stand.client} grantKey="alpha:bea" />);
    await settle();
    await at.page.click(`[aria-label="Open ${CLIENT.name}'s record"]`);
    await settle();
    expect(at.typed()).toBeUndefined();
    expect(at.updates()).toEqual([]);
  } finally {
    await at.end();
  }
}

describe("a client record's contacts on the Clients panel", () => {
  it(
    'the record lists its contacts as record.get answers, the main one first and marked',
    listsContacts,
  );
  it(
    'Add contact on the record sends record.create with its operation id, then reads the record again',
    addsThroughTheRecord,
  );
  it(
    "an archived client's record lists its contacts and offers no contact control",
    archivedReadsOnly,
  );
  it("a business or person switch drops the client's contacts from the screen", switchDrops);
  it('a record.get answer with no contacts list is not drawn as a record', noListUnreadable);
  it(
    'a newer phone number arriving keeps the typed email, sends nothing, and Done saves only the email at the revision opened on',
    newerPhoneArrives,
  );
  it('the client archived elsewhere puts the boxes away until it is restored', async () => {
    const archived = recordWith([contact(RUTH, 'Ruth Park', true)], true);
    await withdrawnLive(archived, 'ruth@example.test');
  });
  it('the contact unlinked elsewhere closes the boxes for good', async () => {
    await withdrawnLive(recordWith([contact(LEE, 'Lee Wong')]));
  });
  it('another person signed in at the same tab opens no boxes', ownerChangeWithdraws);
});
