// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
//
// AW-04 (U10; U7-SCORE's fourth fork): the drawer's planning allowance line,
// drawn in the real drawer (`AssistantView`). The operations client is a
// recorder standing in for the network only; the read itself is proven on the
// real database in `tests/broker/aw-04-planning-allowance-read.test.ts`.

import { afterEach, describe, expect, it } from 'vitest';
import { AssistantView } from '../../apps/web/src/views/assistant.tsx';
import type { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { mount, settle } from './mount.tsx';
import { press, track, unmountAll } from './mp-7-11-drawer-fixtures.tsx';

afterEach(unmountAll);

const CONVERSATION = '44444444-4444-4444-8444-444444444444';

interface Asked {
  readonly name: string;
  readonly body: Readonly<Record<string, unknown>>;
}

const NO_SPEND = { spentMinor: 0, heldMinor: 0 };

const allowance = (
  leftMinor: number,
  conversation?: { spentMinor: number; heldMinor: number },
  limitMinor = 5_000,
) => ({
  ok: true,
  value: {
    ok: true,
    allowance: {
      set: false,
      currency: 'AUD',
      limitMinor,
      leftMinor,
      conversation: conversation ?? NO_SPEND,
    },
  },
});

const NEARLY = 'The AI chat budget is nearly used: AUD 5.00 left of AUD 50.00.';
const USED_UP = "The AI chat budget is used up, so the agent can't answer until it is raised.";

function recorder(answer: (body: Readonly<Record<string, unknown>>) => unknown): {
  readonly client: OperationsClient;
  readonly asked: Asked[];
} {
  const asked: Asked[] = [];
  const client = {
    read: async (name: string, body: Readonly<Record<string, unknown>>) => {
      // The model picker's read (CS-7.30) and the correction desks' list (C80) are
      // their own suites'; nothing here is about them.
      if (name === 'conversation.models' || name === 'live_correction.list') {
        return await Promise.resolve({ unavailable: true, because: 'not asked here' });
      }
      asked.push({ name, body });
      return await Promise.resolve(answer(body));
    },
    mutate: async () =>
      await Promise.resolve({
        ok: true,
        value: { recordId: '', revision: 0, detail: { conversationId: CONVERSATION } },
      }),
  } as unknown as OperationsClient;
  return { client, asked };
}

async function drawer(answer: (body: Readonly<Record<string, unknown>>) => unknown) {
  const { client, asked } = recorder(answer);
  const page = track(
    await mount(
      <AssistantView
        client={client}
        route="agency:settings"
        here="/settings"
        entry={null}
        onClose={() => {}}
      />,
    ),
  );
  await settle();
  return { page, asked };
}

describe('AW-04 planning allowance read: the drawer', () => {
  it('a drawer with budget to spare shows only the chat: no budget line, note or suggestions', async () => {
    const { page, asked } = await drawer(() => allowance(3_755));
    expect(asked).toStrictEqual([{ name: 'conversation.allowance', body: {} }]);
    expect(page.all('[data-message-role]')).toHaveLength(0);
    expect(page.find('[data-assistant="allowance"]')).toBeNull();
    expect(page.find('[aria-label="Suggested questions"]')).toBeNull();
    expect(page.text()).not.toContain('AUD');
    expect(page.text()).not.toContain('Fresh conversation');
  });

  it('a new tab opens blank too', async () => {
    const { page } = await drawer(() => allowance(3_755));
    await page.click('[data-assistant="new"]');
    await settle();
    expect(page.all('[data-message-role]')).toHaveLength(0);
    expect(page.text()).not.toContain('Fresh conversation');
  });

  it('a new blank tab reads the budget afresh, never showing the last tab’s figures', async () => {
    const answers = [allowance(500), allowance(0)];
    const { page, asked } = await drawer(() => answers.shift() ?? allowance(0));
    expect(page.find('[data-assistant="allowance"]')?.textContent).toBe(NEARLY);
    await page.click('[data-assistant="new"]');
    await settle();
    expect(asked).toHaveLength(2);
    expect(page.find('[data-assistant="allowance"]')?.textContent).toBe(USED_UP);
  });
});

describe('AW-04 planning allowance read: the line only when the budget runs low', () => {
  it('with a tenth or less left, one plain line says the budget is nearly used', async () => {
    const { page } = await drawer(() => allowance(500));
    expect(page.all('[data-assistant="allowance"]')).toHaveLength(1);
    expect(page.find('[data-assistant="allowance"]')?.textContent).toBe(NEARLY);
  });

  it('just over a tenth left draws no line', async () => {
    const { page } = await drawer(() => allowance(501));
    expect(page.find('[data-assistant="allowance"]')).toBeNull();
  });

  it('with nothing left, the line says the budget is used up', async () => {
    for (const answer of [allowance(0), allowance(0, undefined, 0)]) {
      // eslint-disable-next-line no-await-in-loop -- one drawer per answer
      const { page } = await drawer(() => answer);
      expect(page.find('[data-assistant="allowance"]')?.textContent).toBe(USED_UP);
      // eslint-disable-next-line no-await-in-loop
      await unmountAll();
    }
  });
});

describe('AW-04 planning allowance read: a read that does not answer', () => {
  it('AW-04 planning allowance read: a refused or unavailable read draws no line and no figure', async () => {
    for (const answer of [
      { refused: true, code: 'SCOPE_NOT_GRANTED', names: [], fixes: ['no live grant covers it'] },
      { unavailable: true, because: 'The API answered 503.' },
    ]) {
      // eslint-disable-next-line no-await-in-loop -- one drawer per answer
      const { page } = await drawer(() => answer);
      expect(page.find('[data-assistant="allowance"]')).toBeNull();
      expect(page.text()).not.toContain('AUD');
      // eslint-disable-next-line no-await-in-loop
      await unmountAll();
    }
  });
});

describe('AW-04 planning allowance read: the line follows the spend', () => {
  it('a reply settling reads the budget again, and the line comes when it runs low', async () => {
    let reads = 0;
    const { page } = await drawer((body) => {
      if (body['conversationId'] !== CONVERSATION) return allowance(3_755);
      reads += 1;
      return reads === 1
        ? allowance(3_755, { spentMinor: 745, heldMinor: 500 })
        : allowance(0, { spentMinor: 4_990, heldMinor: 0 });
    });
    await page.type('[data-assistant="input"]', 'Plan the supplier follow-up');
    await press(page, '[data-assistant="input"]', 'Enter');
    await settle();
    expect(page.find('[data-assistant="allowance"]')).toBeNull();
    const before = reads;
    await page.type('[data-assistant="input"]', 'And the second supplier');
    await press(page, '[data-assistant="input"]', 'Enter');
    await settle();
    expect(reads).toBeGreaterThan(before);
    expect(page.find('[data-assistant="allowance"]')?.textContent).toBe(USED_UP);
  });
});
