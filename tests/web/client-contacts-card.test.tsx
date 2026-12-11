// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
// Contacts open from chips into one card. Its writes retain the existing
// command bodies, revisions and retry identifiers.

import { afterEach, describe, expect, it } from 'vitest';
import type { CallResult } from '../../apps/web/src/operations/client.ts';
import {
  CLIENT,
  LEE,
  RUTH,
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
});
