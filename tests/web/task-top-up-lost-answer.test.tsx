// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// #3781: a budget top-up whose answer never came. The page keeps the attempt
// above its read and sends that one again, so the budget is raised once. The
// server here keeps operation ids and refuses a moved figure, as the real one does.

import { afterEach, expect, it, vi } from 'vitest';
import { json, unmountAll } from './perspective-support.tsx';
import { tick } from './task-page-stub.tsx';
import { bodyOf, page } from './task-split-support.tsx';

afterEach(async () => {
  await unmountAll();
  document.body.replaceChildren();
  vi.unstubAllEnvs();
});

type Turn = 'answer' | 'lose the answer' | 'never arrive' | 'ask for a fresh sign-in';

const refusal = (code: string, status: number) =>
  json({ refused: true, code, names: [], fixes: [`The server said ${code}.`] }, status);
const lost = (): never => {
  throw new TypeError('Failed to fetch');
};

/** The split page over a budget of 2,500, its top-ups taking `turns` and then answering. */
async function budget(turns: Turn[], over: Record<string, unknown> = {}) {
  const envelope = {
    id: 'env-1',
    capId: 'cap-1',
    currency: 'AUD',
    maximumMinor: 250_000,
    heldMinor: 0,
    actualMinor: 180_000,
  };
  const kept = new Set<unknown>();
  let sent: Awaited<ReturnType<typeof page>>['sent'] = [];
  const topUp = (): Response => {
    const turn = turns.shift() ?? 'answer';
    if (turn === 'never arrive') return lost();
    if (turn === 'ask for a fresh sign-in') return refusal('STEP_UP_REQUIRED', 403);
    const body = bodyOf(sent, 'budget/top_up').at(-1) ?? {};
    if (!kept.has(body['operationId'])) {
      if (body['fromMaximumMinor'] !== envelope.maximumMinor) return refusal('VERSION_STALE', 409);
      kept.add(body['operationId']);
      envelope.maximumMinor += Number(body['amountMinor']);
    }
    if (turn === 'lose the answer') return lost();
    return json({ recordId: 'task', revision: null, detail: { state: 'applied' } });
  };
  const shown = await page(
    { envelope, capCurrency: 'AUD', ...over },
    { grants: ['task:write', 'billing:decide'], answers: { 'budget/top_up': topUp } },
  );
  sent = shown.sent;
  const press = async () => {
    await shown.view.click('[data-top-up="submit"]');
    await tick();
  };
  return {
    view: shown.view,
    envelope,
    press,
    topUps: () => bodyOf(sent, 'budget/top_up'),
    box: () => shown.view.find('#top-up-amount') as HTMLInputElement,
  };
}

it('a lost answer: the page says it may have been applied, and sends the same one again', async () => {
  const { view, envelope, press, topUps, box } = await budget(['lose the answer']);
  await view.type('#top-up-amount', '10');
  await press();
  expect(view.find('[data-top-up="envelope"]')?.textContent).toContain('2,510.00');
  expect(view.find('[data-top-up="unanswered"]')?.textContent).toContain('may already have been');
  expect(box().value).toBe('10');
  expect(box().disabled).toBe(true);
  await press();
  const [first, second] = topUps();
  expect(topUps()).toHaveLength(2);
  expect(second).toEqual(first);
  expect(second).toMatchObject({ amountMinor: 1_000, fromMaximumMinor: 250_000 });
  expect(envelope.maximumMinor).toBe(251_000);
  expect(view.find('[data-top-up="unanswered"]')).toBeNull();
  expect(box().disabled).toBe(false);
});

it('a lost answer with a description open: one press does not raise the budget twice', async () => {
  const { view, envelope, press, topUps } = await budget(['lose the answer'], {
    description: 'The words as saved.',
  });
  await view.click('[data-writing="description"] button');
  await view.type('#top-up-amount', '10');
  await press();
  expect(view.find('[data-top-up="envelope"]')?.textContent).toContain('2,510.00');
  await press();
  expect(topUps()).toHaveLength(2);
  expect(topUps()[1]).toEqual(topUps()[0]);
  expect(envelope.maximumMinor).toBe(251_000);
});

it('a resend refused for a fresh sign-in settles nothing: the same one is still kept', async () => {
  const { view, envelope, press, topUps } = await budget([
    'lose the answer',
    'ask for a fresh sign-in',
  ]);
  await view.type('#top-up-amount', '10');
  await press();
  await press();
  expect(view.find('[data-top-up="refusal"]')?.textContent).toContain('STEP_UP_REQUIRED');
  expect(view.find('[data-top-up="unanswered"]')).not.toBeNull();
  await press();
  expect(new Set(topUps().map((body) => body['operationId'])).size).toBe(1);
  expect(envelope.maximumMinor).toBe(251_000);
});

it('a resend the server judged and refused ends the attempt, and the next is a new one', async () => {
  const { view, envelope, press, topUps, box } = await budget(['never arrive']);
  await view.type('#top-up-amount', '10');
  await press();
  // Somebody else's top-up lands before the resend.
  envelope.maximumMinor = 300_000;
  await press();
  expect(view.find('[data-top-up="refusal"]')?.textContent).toContain('VERSION_STALE');
  expect(view.find('[data-top-up="unanswered"]')).toBeNull();
  expect(box().disabled).toBe(false);
  await view.type('#top-up-amount', '10');
  await press();
  const [first, , third] = topUps();
  expect(third?.['operationId']).not.toBe(first?.['operationId']);
  expect(third).toMatchObject({ fromMaximumMinor: 300_000 });
  expect(envelope.maximumMinor).toBe(301_000);
});
