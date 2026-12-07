// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
//
// #2644: a client record's contacts list and person card (CS-7.10, CS-7.11,
// CS-7.12; CR-23, CR-24). The list shows each contact's card, the main contact
// first and marked; email and phone open the mail or phone app. Add contact
// sends `record.create` of a person with the lines filled in. Edit opens every
// line's box; Done sends only the lines that changed as one `record.update`
// against the revision the card was read at, and Cancel sends nothing. Make
// main and Remove send their commands. An attempt whose answer was lost keeps
// its operation id, so pressing again replays rather than writing twice. An
// archived client's contacts read and offer no control.

import { afterEach, describe, expect, it } from 'vitest';
import {
  ClientContacts,
  type ContactCard,
  type ContactSend,
} from '../../apps/web/src/screens/contacts/ClientContacts.tsx';
import type { CallResult } from '../../apps/web/src/operations/client.ts';
import { mount, type Mounted } from '../surfaces/mount.tsx';

const CLIENT = '00000000-0000-4000-8000-0000000000c1';
const RUTH = '00000000-0000-4000-8000-0000000000a1';
const LEE = '00000000-0000-4000-8000-0000000000a2';

const card = (personId: string, name: string, extra: Partial<ContactCard> = {}): ContactCard => ({
  personId,
  name,
  role: null,
  isMain: false,
  email: null,
  phone: null,
  revision: 1,
  lines: [
    { key: 'job_title', label: 'Job title', value: null },
    { key: 'how_to_reach', label: 'How to reach them', value: null },
    { key: 'photo', label: 'Photo', value: null },
  ],
  ...extra,
});

const CONTACTS: readonly ContactCard[] = [
  card(RUTH, 'Ruth Park', {
    role: 'Accounts',
    isMain: true,
    email: 'ruth@example.test',
    phone: '07 4771 1234',
    revision: 3,
    lines: [
      { key: 'job_title', label: 'Job title', value: 'Office manager' },
      { key: 'how_to_reach', label: 'How to reach them', value: 'Mornings' },
      { key: 'photo', label: 'Photo', value: null },
    ],
  }),
  card(LEE, 'Lee Wong', { role: 'Buyer' }),
];

interface Sent {
  readonly name: string;
  readonly body: Readonly<Record<string, unknown>>;
  readonly operationId: string;
  readonly expectedRevision: number | undefined;
}

/** A server that records each write and answers with what the case queues, else applied. */
function server(answers: CallResult<unknown>[] = []): { sent: Sent[]; send: ContactSend } {
  const sent: Sent[] = [];
  const send: ContactSend = async (name, body, options) => {
    sent.push({
      name,
      body,
      operationId: options.operationId,
      expectedRevision: options.expectedRevision,
    });
    return await Promise.resolve(answers.shift() ?? { ok: true, value: { recordId: null } });
  };
  return { sent, send };
}

let ids = 0;
const newOperationId = (): string => `op-${String((ids += 1))}`;

const live: Mounted[] = [];
afterEach(async () => {
  for (const view of live.splice(0)) {
    // eslint-disable-next-line no-await-in-loop -- one act() scope at a time
    await view.unmount();
  }
});

async function show(
  send: ContactSend,
  options: { readonly archived?: boolean; readonly changed?: () => void } = {},
): Promise<Mounted> {
  const view = await mount(
    <ClientContacts
      clientId={CLIENT}
      contacts={CONTACTS}
      archived={options.archived ?? false}
      send={send}
      newOperationId={newOperationId}
      onChanged={options.changed ?? (() => null)}
    />,
  );
  live.push(view);
  return view;
}

const rowOf = (personId: string): string => `[data-contact="${personId}"]`;

/** The first element matching, or null. */
const pick = (view: Mounted, selector: string): Element | null => view.host.querySelector(selector);

async function listsCards(): Promise<void> {
  const view = await show(server().send);
  const rows = view.all('[data-contact]').map((row) => (row as HTMLElement).dataset['contact']);
  expect(rows).toEqual([RUTH, LEE]);
  expect(pick(view, `${rowOf(RUTH)} [data-main]`)?.textContent).toContain('Main contact');
  expect(pick(view, `${rowOf(LEE)} [data-main]`)).toBeNull();
  expect(pick(view, `${rowOf(RUTH)} a[href="mailto:ruth@example.test"]`)).not.toBeNull();
  expect(pick(view, `${rowOf(RUTH)} a[href="tel:0747711234"]`)).not.toBeNull();
  expect(pick(view, rowOf(RUTH))?.textContent).toContain('Office manager');
  expect(pick(view, rowOf(RUTH))?.textContent).toContain('Accounts');
  expect(pick(view, rowOf(RUTH))?.textContent).toContain('How to reach them');
}

async function addsContact(): Promise<void> {
  let changed = 0;
  const { sent, send } = server([{ unavailable: true, because: 'The connection dropped.' }]);
  const view = await show(send, { changed: () => (changed += 1) });
  await view.click('[data-contact-add]');
  await view.type('#contact-new-name', 'Mo Diaz');
  await view.type('#contact-new-email', 'mo@example.test');
  await view.type('#contact-new-role', 'Owner');
  await view.click('[data-contact-save]');
  expect(view.text()).toContain('The connection dropped.');
  await view.click('[data-contact-save]');
  expect(sent.map((each) => each.name)).toEqual(['record.create', 'record.create']);
  expect(sent[0]?.body).toEqual({
    type: 'person',
    clientRecordId: CLIENT,
    fields: { name: 'Mo Diaz', email: 'mo@example.test', role: 'Owner' },
  });
  expect(sent[1]?.operationId).toBe(sent[0]?.operationId);
  expect(changed).toBe(1);
}

async function editsInPlace(): Promise<void> {
  let changed = 0;
  const { sent, send } = server();
  const view = await show(send, { changed: () => (changed += 1) });
  await view.click(`${rowOf(RUTH)} [data-contact-edit]`);
  await view.type(`#contact-${RUTH}-email`, 'ruth.new@example.test');
  await view.type(`#contact-${RUTH}-job_title`, '');
  await view.click(`${rowOf(RUTH)} [data-contact-done]`);
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({
    name: 'record.update',
    body: {
      clientRecordId: CLIENT,
      recordId: RUTH,
      fields: { email: 'ruth.new@example.test', job_title: null },
    },
    expectedRevision: 3,
  });
  expect(changed).toBe(1);
}

async function cancelSendsNothing(): Promise<void> {
  const { sent, send } = server();
  const view = await show(send);
  await view.click(`${rowOf(LEE)} [data-contact-edit]`);
  await view.type(`#contact-${LEE}-name`, 'Somebody else');
  await view.click(`${rowOf(LEE)} [data-contact-cancel]`);
  expect(sent).toEqual([]);
  expect(pick(view, rowOf(LEE))?.textContent).toContain('Lee Wong');
  expect(pick(view, `#contact-${LEE}-name`)).toBeNull();
}

async function mainAndRemove(): Promise<void> {
  const { sent, send } = server();
  const view = await show(send);
  expect(pick(view, `${rowOf(RUTH)} [data-contact-make-main]`)).toBeNull();
  await view.click(`${rowOf(LEE)} [data-contact-make-main]`);
  await view.click(`${rowOf(RUTH)} [data-contact-remove]`);
  expect(sent.map((each) => [each.name, each.body])).toEqual([
    ['record.set_main_contact', { recordId: CLIENT, contactRecordId: LEE }],
    ['record.unlink', { recordId: CLIENT, contactRecordId: RUTH }],
  ]);
  expect(new Set(sent.map((each) => each.operationId)).size).toBe(2);
}

async function refusalInServerWords(): Promise<void> {
  const refusal = {
    refused: true,
    code: 'FIELD_VALUE_INVALID',
    names: ['email'],
    fixes: ['Send one email address, or null to retire the current one.'],
  };
  const { send } = server([refusal as unknown as CallResult<unknown>]);
  const view = await show(send);
  await view.click(`${rowOf(LEE)} [data-contact-edit]`);
  await view.type(`#contact-${LEE}-email`, 'not an address');
  await view.click(`${rowOf(LEE)} [data-contact-done]`);
  expect(view.text()).toContain('Send one email address');
  expect(pick(view, `#contact-${LEE}-email`)).not.toBeNull();
}

async function archivedReadsOnly(): Promise<void> {
  const view = await show(server().send, { archived: true });
  expect(view.all('[data-contact]')).toHaveLength(2);
  for (const control of [
    '[data-contact-add]',
    '[data-contact-edit]',
    '[data-contact-make-main]',
    '[data-contact-remove]',
  ]) {
    expect(pick(view, control)).toBeNull();
  }
}

describe('a client record: contacts list and person card', () => {
  it('lists each contact, the main one first and marked, with mail and phone links', listsCards);
  it(
    'Add contact sends record.create of a person; a lost answer keeps its operation id',
    addsContact,
  );
  it(
    'Edit then Done sends only the changed lines as one record.update at the read revision',
    editsInPlace,
  );
  it('Cancel sends nothing and puts the card back', cancelSendsNothing);
  it('Make main and Remove send their commands, each its own operation', mainAndRemove);
  it('a refusal shows in the server words and keeps the boxes open', refusalInServerWords);
  it("an archived client's contacts read and offer no control", archivedReadsOnly);
});
