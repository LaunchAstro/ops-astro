// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
// Contacts open from chips into one card. Its writes retain the existing
// command bodies, revisions and retry identifiers.

import { afterEach, describe, expect, it } from 'vitest';
import type { CallResult } from '../../apps/web/src/operations/client.ts';
import {
  ClientContacts,
  type ContactCard,
  type ContactSend,
} from '../../apps/web/src/screens/contacts/ClientContacts.tsx';
import {
  CLIENT,
  CONTACTS,
  LEE,
  RUTH,
  newOperationId,
  pick,
  rowOf,
  server,
  show,
  unmountAll,
} from './client-contacts-world.tsx';

afterEach(unmountAll);

async function listsCards(): Promise<void> {
  const view = await show(server().send);
  expect(view.all('[data-contact]')).toHaveLength(0);
  expect(view.all('[data-contact-chip]').map((chip) => chip.textContent)).toEqual([
    '★ Ruth Park',
    'Lee Wong',
  ]);
  await view.click(`[data-contact-chip="${RUTH}"]`);
  expect(pick(view, `${rowOf(RUTH)} [data-main]`)?.textContent).toContain('main contact');
  expect(pick(view, `${rowOf(RUTH)} a[href="mailto:ruth@example.test"]`)).not.toBeNull();
  expect(pick(view, `${rowOf(RUTH)} a[href="tel:0747711234"]`)).not.toBeNull();
  expect(pick(view, rowOf(RUTH))?.textContent).toContain('Office manager');
  expect(pick(view, rowOf(RUTH))?.textContent).toContain('Accounts');
  expect(pick(view, rowOf(RUTH))?.textContent).toContain('How to reach them');
  await view.click(`[data-contact-chip="${LEE}"]`);
  expect(view.all('[data-contact]')).toHaveLength(1);
  expect(pick(view, rowOf(RUTH))).toBeNull();
  expect(pick(view, rowOf(LEE))?.textContent).toContain('Lee Wong');
  await view.click(`[data-contact-chip="${LEE}"]`);
  expect(view.all('[data-contact]')).toHaveLength(0);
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
  await view.click(`[data-contact-chip="${RUTH}"]`);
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
  await view.click(`[data-contact-chip="${LEE}"]`);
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
  await view.click(`[data-contact-chip="${RUTH}"]`);
  expect(pick(view, `${rowOf(RUTH)} [data-contact-make-main]`)).toBeNull();
  await view.click(`[data-contact-chip="${LEE}"]`);
  await view.click(`${rowOf(LEE)} [data-contact-make-main]`);
  await view.click(`[data-contact-chip="${RUTH}"]`);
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
  await view.click(`[data-contact-chip="${LEE}"]`);
  await view.click(`${rowOf(LEE)} [data-contact-edit]`);
  await view.type(`#contact-${LEE}-email`, 'not an address');
  await view.click(`${rowOf(LEE)} [data-contact-done]`);
  expect(view.text()).toContain('Send one email address');
  expect(pick(view, `#contact-${LEE}-email`)).not.toBeNull();
}

async function staleEditKeepsDraft(): Promise<void> {
  const { send, sent } = server([
    {
      refused: true,
      code: 'REVISION_STALE',
      names: ['email'],
      fixes: ['Someone else saved first. Read the record again before saving.'],
    } as unknown as CallResult<unknown>,
  ]);
  const view = await show(send);
  await view.click(`[data-contact-chip="${RUTH}"]`);
  await view.click('[data-contact-edit]');
  await view.type(`#contact-${RUTH}-email`, 'new@example.test');
  await view.click('[data-contact-done]');
  expect(view.text()).toContain('Someone else saved first');
  expect((pick(view, `#contact-${RUTH}-email`) as HTMLInputElement).value).toBe('new@example.test');
  expect(sent[0]?.expectedRevision).toBe(3);
}

async function archivedReadsOnly(): Promise<void> {
  const view = await show(server().send, { archived: true });
  expect(view.all('[data-contact-chip]')).toHaveLength(2);
  await view.click(`[data-contact-chip="${RUTH}"]`);
  for (const control of [
    '[data-contact-add]',
    '[data-contact-edit]',
    '[data-contact-make-main]',
    '[data-contact-remove]',
  ]) {
    expect(pick(view, control)).toBeNull();
  }
}

const EMAIL = `#contact-${RUTH}-email`;

/** Ruth's card open in its boxes with an email typed, and the same view drawn again from a later read. */
async function editingRuth(answers: CallResult<unknown>[] = []) {
  const { sent, send } = server(answers);
  let reads = 0;
  const drawn = (contacts: readonly ContactCard[], archived = false) => (
    <ClientContacts
      clientId={CLIENT}
      contacts={contacts}
      archived={archived}
      send={send satisfies ContactSend}
      newOperationId={newOperationId}
      onChanged={() => (reads += 1)}
    />
  );
  const view = await show(send);
  await view.render(drawn(CONTACTS));
  await view.click(`[data-contact-chip="${RUTH}"]`);
  await view.click('[data-contact-edit]');
  await view.type(EMAIL, 'ruth.new@example.test');
  const again = async (contacts: readonly ContactCard[], archived = false): Promise<void> => {
    await view.render(drawn(contacts, archived));
  };
  const typed = (): string | undefined => (pick(view, EMAIL) as HTMLInputElement | null)?.value;
  return { view, sent, again, typed, reads: () => reads };
}

const [ruth, lee] = CONTACTS as readonly [ContactCard, ContactCard];
const newPhone = (revision: number): ContactCard => ({ ...ruth, phone: '07 4771 9999', revision });
const refusedAs = (code: string): CallResult<unknown> =>
  ({
    refused: true,
    code,
    names: [],
    fixes: ['Read it again.'],
  }) as unknown as CallResult<unknown>;
const LOST: CallResult<unknown> = { unavailable: true, because: 'The connection dropped.' };

async function lostAnswerIsSentAgainAsItWas(): Promise<void> {
  const { view, sent, again, typed } = await editingRuth([LOST, refusedAs('VERSION_STALE')]);
  await again([newPhone(4), lee]);
  await view.click('[data-contact-done]');
  expect(typed()).toBe('ruth.new@example.test');
  await view.click('[data-contact-done]');
  // The same save, under its first id: nobody has chosen to save over the new phone yet.
  expect(sent[1]).toStrictEqual(sent[0]);
  expect(sent[0]?.expectedRevision).toBe(3);
  await view.click('[data-contact-done]');
  expect(sent[2]).toMatchObject({
    body: { fields: { email: 'ruth.new@example.test' } },
    expectedRevision: 4,
  });
  expect(sent[2]?.operationId).not.toBe(sent[0]?.operationId);
  expect(typed()).toBeUndefined();
}

async function otherRefusalKeepsTheOpeningRevision(): Promise<void> {
  const { view, sent, again } = await editingRuth([refusedAs('FIELD_VALUE_INVALID')]);
  await again([newPhone(4), lee]);
  await view.click('[data-contact-done]');
  await view.click('[data-contact-done]');
  expect(sent.map((each) => each.expectedRevision)).toEqual([3, 3]);
}

async function staleWithNothingNewerDrawnReadsAgain(): Promise<void> {
  const { view, sent, again, typed, reads } = await editingRuth([refusedAs('VERSION_STALE')]);
  await view.click('[data-contact-done]');
  expect(reads()).toBe(1);
  expect(sent).toHaveLength(1);
  await again([newPhone(4), lee]);
  expect(typed()).toBe('ruth.new@example.test');
  expect(pick(view, '[data-contact-changed]')?.textContent).toContain('07 4771 9999');
  await view.click('[data-contact-done]');
  expect(sent[1]?.expectedRevision).toBe(4);
}

async function archivingWithdrawsTheBoxes(): Promise<void> {
  const { view, sent, again, typed } = await editingRuth();
  await view.click('[data-contact-add]');
  expect(pick(view, '[data-contact-new]')).not.toBeNull();
  await again(CONTACTS, true);
  expect(typed()).toBeUndefined();
  expect(pick(view, '[data-contact-new]')).toBeNull();
  // The client is restored: nothing opens by itself.
  await again(CONTACTS);
  expect(typed()).toBeUndefined();
  expect(pick(view, '[data-contact-new]')).toBeNull();
  expect(pick(view, '[data-contact-edit]')).not.toBeNull();
  expect(sent).toEqual([]);
}

async function unlinkingWithdrawsTheBoxes(): Promise<void> {
  const { view, sent, again, typed } = await editingRuth();
  await again([lee]);
  expect(pick(view, rowOf(RUTH))).toBeNull();
  await again(CONTACTS);
  expect(typed()).toBeUndefined();
  expect(sent).toEqual([]);
}

describe('a client record: contacts list and person card', () => {
  it('opens one chip at a time, with the main mark, role and mail and phone links', listsCards);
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
  it('a stale edit keeps its draft and quotes the refusal', staleEditKeepsDraft);
  it("an archived client's contacts read and offer no control", archivedReadsOnly);
  it(
    'a save whose answer was lost is sent again as it was, not over a newer contact',
    lostAnswerIsSentAgainAsItWas,
  );
  it(
    'a refusal of what was typed keeps the revision opened on',
    otherRefusalKeepsTheOpeningRevision,
  );
  it(
    'a stale save with nothing newer drawn reads the contact again',
    staleWithNothingNewerDrawnReadsAgain,
  );
  it(
    'archiving the client closes the boxes, and restoring it opens none',
    archivingWithdrawsTheBoxes,
  );
  it('a contact unlinked while its boxes are open takes them with it', unlinkingWithdrawsTheBoxes);
});
