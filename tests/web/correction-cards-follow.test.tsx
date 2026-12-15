// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// #1695: the correction cards in the live app. A card comes from
// `live_correction.list`, so it is drawn again after a reload; an approved or
// accepted card reads its correction again every few seconds until a final
// state; a published card opens its receipts (`live_correction.receipts`);
// and the person's approve is the button "Launch". The server's decision
// stays `approve`.

import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FOLLOW_MS } from '../../apps/web/src/assistant/use-corrections.ts';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { SidebarCorrections } from '../../apps/web/src/views/correction-card.tsx';
import { mount, unmountAll } from './perspective-support.tsx';
import { tick } from './task-page-stub.tsx';
import { V1, card, controls, refusal } from './sidebar-corrections-support.tsx';
import { api, heldApi } from './correction-follow-server.ts';

/** Move the fake clocks on by `ms` a second at a time, letting React draw each answer as it lands. */
const stepped = async (ms: number): Promise<void> => {
  for (let left = ms; left > 0; left -= 1000) {
    // oxlint-disable-next-line no-await-in-loop
    await act(async () => {
      await vi.advanceTimersByTimeAsync(Math.min(1000, left));
    });
  }
};

afterEach(unmountAll);

describe('a card survives a reload', () => {
  it('a fresh mount lists the business’s corrections with their current state', async () => {
    const { client } = api('alpha', ['live', 'requested']);
    const view = await mount(<SidebarCorrections client={client} />);
    await tick();
    const states = view
      .all('[data-correction-card]')
      .map((one) => (one as HTMLElement).dataset['correctionState']);
    expect(states.toSorted()).toStrictEqual(['published', 'requested']);
    expect(card(view)?.textContent).toContain('alongside');
    expect(card(view)?.textContent).toContain('beside');
  });

  it('draws the cards with no door where the host hands in no site read', async () => {
    const { client } = api('alpha', ['requested']);
    const view = await mount(<SidebarCorrections client={client} />);
    await tick();
    expect(view.find('[data-correction-door]')).toBeNull();
    expect(view.all('[data-correction-card]')).toHaveLength(1);
  });

  it('says a refused list in plain words, never its code', async () => {
    const fetch = (() =>
      Promise.resolve(refusal('CONTENT_DRIFTED', 409))) as unknown as typeof globalThis.fetch;
    const client = new OperationsClient({
      origin: '',
      businessKey: 'alpha',
      signedIn: true,
      fetch,
    });
    const view = await mount(<SidebarCorrections client={client} />);
    await tick();
    expect(view.find('[data-correction-list-refusal]')?.textContent).toMatch(/page changed/iu);
    expect(view.text()).not.toContain('CONTENT_DRIFTED');
  });
});

async function refreshesWaitingCards(): Promise<void> {
  // The waiting card is read once its (absent) check has lapsed, at 10 s; each read's
  // check holds 20 s. At 30 s the live fallback refreshes every listed card too.
  const { client, sent } = api('alpha', ['requested', 'live', 'failed', 'rejected'], [], 20_000);
  await mount(<SidebarCorrections client={client} />);
  await stepped(FOLLOW_MS * 5);
  expect(sent('/live_correction/read').map((call) => call.body)).toStrictEqual([
    { correctionId: 'c-1' },
  ]);
  await stepped(16_000);
  const refreshed = sent('/live_correction/read');
  // The check renewal and floor may meet; each card still gets its checked read.
  expect(new Set(refreshed.map((call) => call.body['correctionId']))).toEqual(
    new Set(['c-1', 'c-2', 'c-3', 'c-4']),
  );
  const afterFloor = refreshed.length;
  await stepped(18_000);
  expect(sent('/live_correction/read')).toHaveLength(afterFloor);
}

describe('an approved card follows its correction until a final state', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('turns to Published on its own, then stops reading', async () => {
    const { client, sent } = api('alpha', ['accepted'], ['accepted', 'accepted', 'live']);
    const view = await mount(<SidebarCorrections client={client} />);
    await vi.advanceTimersByTimeAsync(0);
    expect(card(view)?.dataset['correctionState']).toBe('approved');
    await vi.advanceTimersByTimeAsync(FOLLOW_MS * 3);
    expect(card(view)?.dataset['correctionState']).toBe('published');
    const reads = sent('/live_correction/read').length;
    expect(reads).toBe(3);
    await vi.advanceTimersByTimeAsync(FOLLOW_MS * 5);
    expect(sent('/live_correction/read')).toHaveLength(reads);
  });

  it(
    'renews waiting checks and refreshes all cards on the thirty-second floor',
    refreshesWaitingCards,
  );

  it('stops following once the drawer is gone', async () => {
    const { client, sent } = api('alpha', ['approved'], ['approved']);
    const view = await mount(<SidebarCorrections client={client} />);
    await vi.advanceTimersByTimeAsync(FOLLOW_MS * 2);
    const reads = sent('/live_correction/read').length;
    expect(reads).toBeGreaterThan(0);
    await view.unmount();
    await vi.advanceTimersByTimeAsync(FOLLOW_MS * 5);
    expect(sent('/live_correction/read')).toHaveLength(reads);
  });
});

describe('a published card shows its receipts', () => {
  it('opens the commit, the deployment and the before and after captures', async () => {
    const { client, sent } = api('alpha', ['live']);
    const view = await mount(<SidebarCorrections client={client} />);
    await tick();
    expect(sent('/live_correction/receipts')).toHaveLength(0);
    await view.click('[data-correction-receipts-open]');
    await tick();
    expect(sent('/live_correction/receipts').map((call) => call.body)).toStrictEqual([
      { correctionId: 'c-1' },
    ]);
    const receipts = view.find('[data-correction-receipts]')?.textContent ?? '';
    expect(receipts).toContain('0a1b2c3d4e5f');
    expect(receipts).toContain('dpl_7sodhsq');
    expect(receipts).toContain('We work alongside the teams.');
    expect(receipts).toContain('We work beside the teams.');
    expect(receipts).toMatch(/cut short/iu);
  });

  it('offers no receipts on a card that has not been published', async () => {
    const { client } = api('alpha', ['requested', 'approved']);
    const view = await mount(<SidebarCorrections client={client} />);
    await tick();
    expect(view.find('[data-correction-receipts-open]')).toBeNull();
  });
});

describe('the button reads Launch', () => {
  it('a waiting card offers Launch and Decline, and Launch sends approve on its version', async () => {
    // The listed card offers Launch once a read's check holds: the card reads it at 10 s.
    vi.useFakeTimers();
    const { client, sent } = api('alpha', ['requested'], ['requested', 'approved']);
    const view = await mount(<SidebarCorrections client={client} />);
    await vi.advanceTimersByTimeAsync(10_000);
    vi.useRealTimers();
    await tick();
    expect(controls(view)).toStrictEqual(['Launch', 'Decline']);
    await view.click('[data-correction-decide="approve"]');
    await tick();
    expect(sent('/live_correction/decide').map((call) => call.body)).toMatchObject([
      { correctionId: 'c-1', versionId: V1, decision: 'approve' },
    ]);
  });
});

describe('only the newest answer lands', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('a follow-up read overtaken by a newer one is dropped when it lands late', async () => {
    const { client, waiting } = heldApi('alpha', ['accepted', 'live']);
    const view = await mount(<SidebarCorrections client={client} />);
    waiting.shift()?.();
    // The answer's body is read in two turns of the loop.
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(0);
    expect(card(view)?.dataset['correctionState']).toBe('approved');
    await vi.advanceTimersByTimeAsync(FOLLOW_MS * 2);
    // Two follow-up reads are out, neither answered yet.
    expect(waiting).toHaveLength(2);
    const [older, newer] = waiting.splice(0);
    newer?.();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(0);
    expect(card(view)?.dataset['correctionState']).toBe('published');
    older?.();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(0);
    expect(card(view)?.dataset['correctionState']).toBe('published');
  });

  it('a list that lands after a switch of business draws on its own business only', async () => {
    const alpha = heldApi('alpha', []);
    const bravo = api('bravo', []);
    const view = await mount(<SidebarCorrections client={alpha.client} />);
    await view.render(<SidebarCorrections client={bravo.client} />);
    alpha.waiting.shift()?.();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(0);
    expect(view.all('[data-correction-card]')).toHaveLength(0);
    await view.render(<SidebarCorrections client={alpha.client} />);
    await vi.advanceTimersByTimeAsync(0);
    expect(view.all('[data-correction-card]')).toHaveLength(1);
  });
});
