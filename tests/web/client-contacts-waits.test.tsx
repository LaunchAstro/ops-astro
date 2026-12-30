// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
//
// A contact write that waits for its answer. A lost create keeps its operation id though another
// command runs before it is sent again, so nobody is added twice. While Done or Save waits, the
// boxes take no typing. An edit is sent at the revision it opened on until the server calls it
// stale, goes with its contact (#3356), and is put away while the client is archived (#3920).

import { act } from 'react';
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
  boxesLocked,
  heldServer,
  newOperationId,
  pick,
  rowOf,
  server,
  show,
  unmountAll,
} from './client-contacts-world.tsx';

afterEach(unmountAll);

async function lostCreateOutlivesAnotherCommand(): Promise<void> {
  const refusal = { refused: true, code: 'CONTACT_NOT_OF_THIS_CLIENT', names: [], fixes: [] };
  const { sent, send } = server([
    { unavailable: true, because: 'The connection dropped.' },
    refusal as unknown as CallResult<unknown>,
  ]);
  const view = await show(send);
  await view.click('[data-contact-add]');
  await view.type('#contact-new-name', 'Mo Diaz');
  await view.click('[data-contact-save]');
  await view.click(`[data-contact-chip="${LEE}"]`);
  await view.click(`${rowOf(LEE)} [data-contact-make-main]`);
  await view.click('[data-contact-save]');
  expect(sent.map((each) => each.name)).toEqual([
    'record.create',
    'record.set_main_contact',
    'record.create',
  ]);
  expect(sent[2]?.operationId).toBe(sent[0]?.operationId);
  expect(sent[1]?.operationId).not.toBe(sent[0]?.operationId);
}

async function boxesHoldWhileSending(): Promise<void> {
  const held = heldServer();
  const view = await show(held.send);
  await view.click(`[data-contact-chip="${RUTH}"]`);
  await view.click(`${rowOf(RUTH)} [data-contact-edit]`);
  await view.type(`#contact-${RUTH}-email`, 'first@example.test');
  await view.click(`${rowOf(RUTH)} [data-contact-done]`);
  expect(held.sent).toHaveLength(1);
  const editing = boxesLocked(view, RUTH);
  expect(editing.length).toBeGreaterThan(0);
  expect(editing.every((locked) => locked === true)).toBe(true);
  expect(
    view.all('[data-contact-chip]').every((chip) => (chip as HTMLButtonElement).disabled),
  ).toBe(true);
  await act(() => held.answer());
  await view.click('[data-contact-add]');
  await view.type('#contact-new-name', 'Mo Diaz');
  await view.click('[data-contact-save]');
  const adding = boxesLocked(view, 'new');
  expect(adding.length).toBeGreaterThan(0);
  expect(adding.every((locked) => locked === true)).toBe(true);
  await act(() => held.answer());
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

async function editedTextAfterALostAnswerIsANewSave(): Promise<void> {
  const { view, sent, again } = await editingRuth([LOST, refusedAs('VERSION_STALE')]);
  await view.click('[data-contact-done]');
  await again([newPhone(4), lee]);
  await view.type(EMAIL, 'ruth.other@example.test');
  await view.click('[data-contact-done]');
  // Other words take another id, and still the revision opened on.
  expect(sent[1]).toMatchObject({
    body: { fields: { email: 'ruth.other@example.test' } },
    expectedRevision: 3,
  });
  expect(sent[1]?.operationId).not.toBe(sent[0]?.operationId);
}

async function staleThenAnotherChangeSavesOverTheOneShown(): Promise<void> {
  const { view, sent, again } = await editingRuth([refusedAs('VERSION_STALE')]);
  await again([newPhone(4), lee]);
  await view.click('[data-contact-done]');
  await again([{ ...newPhone(5), role: 'Finance lead' }, lee]);
  expect(pick(view, '[data-contact-changed]')?.textContent).toContain('Finance lead');
  await view.click('[data-contact-done]');
  expect(sent.map((each) => each.expectedRevision)).toEqual([3, 5]);
  expect(sent[1]?.body['fields']).toStrictEqual({ email: 'ruth.new@example.test' });
}

async function refusalThenAChangeKeepsTheOpeningRevision(): Promise<void> {
  const { view, sent, again } = await editingRuth([refusedAs('FIELD_VALUE_INVALID')]);
  await view.click('[data-contact-done]');
  await again([newPhone(4), lee]);
  await view.click('[data-contact-done]');
  expect(sent.map((each) => each.expectedRevision)).toEqual([3, 3]);
}

async function archivingPutsTheBoxesAway(): Promise<void> {
  const { view, sent, again, typed } = await editingRuth();
  await view.click('[data-contact-add]');
  expect(pick(view, '[data-contact-new]')).not.toBeNull();
  await again(CONTACTS, true);
  expect(typed()).toBeUndefined();
  expect(pick(view, '[data-contact-new]')).toBeNull();
  // The client is restored: what was typed is there again, as the facts' words are (#3920).
  await again(CONTACTS);
  expect(typed()).toBe('ruth.new@example.test');
  expect(pick(view, '[data-contact-new]')).not.toBeNull();
  expect(sent).toEqual([]);
}

async function aLinePutBackAfterALostSaveIsSent(): Promise<void> {
  const { view, sent, again } = await editingRuth([LOST, refusedAs('VERSION_STALE')]);
  await view.click('[data-contact-done]');
  await view.type(EMAIL, 'ruth@example.test');
  await view.click('[data-contact-done]');
  expect(sent[1]).toMatchObject({
    body: { fields: { email: 'ruth@example.test' } },
    expectedRevision: 3,
  });
  // The lost save had been stored: the contact as it stands is shown, and Done then puts it back.
  await again([{ ...ruth, email: 'ruth.new@example.test', revision: 4 }, lee]);
  await view.click('[data-contact-done]');
  expect(sent[2]).toMatchObject({
    body: { fields: { email: 'ruth@example.test' } },
    expectedRevision: 4,
  });
}

async function aRefusedLinePutBackIsNotSent(): Promise<void> {
  const { view, sent, typed } = await editingRuth([refusedAs('FIELD_VALUE_INVALID')]);
  await view.click('[data-contact-done]');
  await view.type(EMAIL, 'ruth@example.test');
  await view.click('[data-contact-done]');
  expect(sent).toHaveLength(1);
  expect(typed()).toBeUndefined();
}

async function theNoticeNamesNobodyForAChangeThatMayBeTheirOwn(): Promise<void> {
  const own = await editingRuth([LOST]);
  await own.view.click('[data-contact-done]');
  await own.again([{ ...ruth, email: 'ruth.new@example.test', revision: 4 }, lee]);
  await own.view.type(EMAIL, 'ruth.other@example.test');
  const notice = pick(own.view, '[data-contact-changed]')?.textContent;
  expect(notice).toContain('It may be your own last save');
  expect(notice).toContain('ruth.new@example.test');
  expect(notice).not.toContain('changed elsewhere');
  // One view at a time: both would hold a box of the same id.
  await unmountAll();
  const theirs = await editingRuth();
  await theirs.again([newPhone(4), lee]);
  expect(pick(theirs.view, '[data-contact-changed]')?.textContent).toContain('changed elsewhere');
}

async function unlinkingWithdrawsTheBoxes(): Promise<void> {
  const { view, sent, again, typed } = await editingRuth();
  await again([lee]);
  expect(pick(view, rowOf(RUTH))).toBeNull();
  await again(CONTACTS);
  expect(typed()).toBeUndefined();
  expect(sent).toEqual([]);
}

describe('a client record: a contact write waiting for its answer', () => {
  it(
    'a create whose answer was lost keeps its operation id after another contact command',
    lostCreateOutlivesAnotherCommand,
  );
  it('the boxes take no typing while their write waits for its answer', boxesHoldWhileSending);
});

describe('a contact being edited while its record is read again', () => {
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
    'words changed after a lost answer are a new save at the revision opened on',
    editedTextAfterALostAnswerIsANewSave,
  );
  it(
    'after a stale refusal, Done saves over the newest contact shown',
    staleThenAnotherChangeSavesOverTheOneShown,
  );
  it(
    'a change arriving after a refusal of what was typed is not saved over',
    refusalThenAChangeKeepsTheOpeningRevision,
  );
  it(
    'archiving the client puts the boxes away, and restoring it brings back what was typed',
    archivingPutsTheBoxesAway,
  );
  it('a line put back after a save that got no answer is sent', aLinePutBackAfterALostSaveIsSent);
  it('a line put back after a refused save is not sent', aRefusedLinePutBackIsNotSent);
  it(
    'the notice names nobody else for a change that may be the person’s own',
    theNoticeNamesNobodyForAChangeThatMayBeTheirOwn,
  );
  it('a contact unlinked while its boxes are open takes them with it', unlinkingWithdrawsTheBoxes);
});
