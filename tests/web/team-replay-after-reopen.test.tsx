// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import type { Mounted } from '../surfaces/mount.tsx';
import { expect, it } from 'vitest';
import { composer, openDirect, readRooms, tick } from './chat-recovery-screen.tsx';

const words = 'Keep one copy';
const submit = '.tmc__conv .composer button[type="submit"]';
const resend = '[data-unsent-resend]';
const edit = '[data-unsent-edit]:enabled';

function tab(blocked = false) {
  const kept = new Map<string, string>();
  return {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (blocked) throw new Error('Storage unavailable');
      kept.set(key, value);
    },
    removeItem: (key: string) => {
      kept.delete(key);
    },
  };
}

type Server = ReturnType<typeof readRooms>;

async function retry(view: 'same' | 'reopen' | 'second', storage = tab()) {
  const api = readRooms();
  let page = await openDirect(api, storage);
  api.state.unanswered = 'after';
  await page.type(composer, words);
  await page.click(submit);
  await tick();
  expect([...api.posted.values()]).toEqual([words]);
  expect(page.find('[data-unsent-resend]')).not.toBeNull();

  if (view !== 'same') {
    if (view === 'reopen') await page.unmount();
    page = await openDirect(api, storage);
  }
  expect(page.find('[data-unsent-words]')?.textContent).toBe(words);
  api.state.unanswered = null;
  api.state.refuse = { refused: true, code: 'NOT_FOUND', names: [], fixes: [] };
  await page.click(resend);
  await tick();
  expect(api.sent).toHaveLength(2);
  expect(api.sent[1]).toEqual(api.sent[0]);
  expect(api.posted.size).toBe(1);

  return finish(page, api);
}

async function finish(page: Mounted, api: Server) {
  const canEdit = page.find('[data-unsent-edit]:enabled') !== null;
  const canReplay = page.find('[data-unsent-resend]') !== null;
  api.state.refuse = null;
  // Follow the action offered, without changing a single word.
  if (canReplay) await page.click(resend);
  else {
    await page.click(edit);
    expect(page.find('input[aria-label="Message Bo"]')).toHaveProperty('value', words);
    await page.click(submit);
  }
  await tick();
  await tick();
  expect(page.find('[data-unsent-words]')).toBeNull();
  expect(api.sent.map((s) => s.at)).toEqual([
    '/chat/send_direct',
    '/chat/send_direct',
    '/chat/send_direct',
  ]);
  expect(api.sent[0]?.body).toMatchObject({
    teammateId: 'p-bo',
    body: words,
    operationId: expect.any(String),
  });
  const ids = api.sent.map((send) => send.body['operationId']);
  expect(api.sent[2]?.body).toEqual({ ...api.sent[0]?.body, operationId: expect.any(String) });
  return {
    canEdit,
    canReplay,
    operations: ids.map((id) => ids.indexOf(id) + 1),
    posts: [...api.posted.values()],
  };
}

const once = { canEdit: false, canReplay: true, operations: [1, 1, 1], posts: [words] };

it('replays one direct send after a lost answer and inconclusive refusal in one view', async () => {
  expect(await retry('same')).toEqual(once);
});

it('keeps Resend after reopening Team between a lost answer and inconclusive refusal', async () => {
  expect(await retry('reopen')).toEqual(once);
});

it('keeps Resend in a second Team view sharing the message', async () => {
  expect(await retry('second')).toEqual(once);
});

it('keeps Resend in a second mounted view when tab writes fail', async () => {
  expect(await retry('second', tab(true))).toEqual(once);
});

it('allows correction after a replay confirms invalid text on reopening', async () => {
  const api = readRooms();
  const storage = tab();
  const first = await openDirect(api, storage);
  api.state.unanswered = 'before';
  await first.type(composer, words);
  await first.click(submit);
  await tick();
  await first.unmount();

  const page = await openDirect(api, storage);
  api.state.unanswered = null;
  api.state.refuse = { refused: true, code: 'FIELD_VALUE_INVALID', names: ['body'], fixes: [] };
  await page.click(resend);
  await tick();
  expect(api.sent).toHaveLength(2);
  expect(api.sent[1]).toEqual(api.sent[0]);
  expect(api.posted.size).toBe(0);
  expect(page.find('[data-unsent-resend]')).toBeNull();
  await page.click(edit);
  expect(page.find('input[aria-label="Message Bo"]')).toHaveProperty('value', words);
  api.state.refuse = null;
  await page.type(composer, 'Corrected');
  await page.click(submit);
  await tick();
  await tick();
  expect(api.sent).toHaveLength(3);
  expect(api.sent[2]?.body['operationId']).not.toBe(api.sent[0]?.body['operationId']);
  expect(api.sent[2]?.body).toMatchObject({
    teammateId: 'p-bo',
    body: 'Corrected',
    operationId: expect.any(String),
  });
  expect([...api.posted.values()]).toEqual(['Corrected']);
  expect(page.find('[data-unsent-words]')).toBeNull();
});
