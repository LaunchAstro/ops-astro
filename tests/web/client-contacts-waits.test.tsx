// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
//
// A contact write that waits for its answer. A create whose answer was
// lost keeps its operation id even when another contact command runs before
// it is sent again, so the retry replays and never adds the person twice.
// While Done or Save waits, the boxes take no typing, so the answer that
// closes them never drops text typed after the write left.

import { act } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import type { CallResult } from '../../apps/web/src/operations/client.ts';
import {
  LEE,
  RUTH,
  boxesLocked,
  heldServer,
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

describe('a client record: a contact write waiting for its answer', () => {
  it(
    'a create whose answer was lost keeps its operation id after another contact command',
    lostCreateOutlivesAnotherCommand,
  );
  it('the boxes take no typing while their write waits for its answer', boxesHoldWhileSending);
});
