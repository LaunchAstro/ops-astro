// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// The browser's half of the per-client region on Connections & signal: the
// client scope bar, the graduation rows and their switches, the standing
// approvals and refusals, and the made-up channels and exceptions. The server
// is a stub that answers `connection.graduation` with the case's own body,
// empty for the fleet and signal reads, and records every call, so the cases
// can prove what each control sends and what sends nothing.

import { act } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import type { RollupFloor } from '../../apps/web/src/data/rollup-floor.ts';
import {
  fillApproval,
  graduationScreen,
  row,
  steppedUp,
  stepUpWith,
  tick,
} from './graduation-fixture.tsx';
import { gated, operationsTo, sentTo } from './graduation-replies.ts';

const { BODY, opened, open } = graduationScreen(
  row('heldauto', 'k-a', 'held', {
    heldBy: 'm-no',
    promotedAt: '2026-09-20T00:00:00Z',
    revision: 6,
  }),
);

afterEach(async () => {
  for (const page of opened.splice(0)) {
    // eslint-disable-next-line no-await-in-loop -- one page at a time
    if (page.host.isConnected) await page.unmount();
  }
});

// eslint-disable-next-line max-lines-per-function -- one stub server, the cases that share it
describe('Scoped fix re-check', () => {
  it('an intervening successful demotion preserves a lost filing operation', async () => {
    const { page, sent } = await open(undefined, { lose: /\/mandate\/file$/u });
    await fillApproval(page);
    await page.click('[data-mandate-add]');
    await tick();
    await page.click('[data-grad="auto"] [data-auto]');
    await tick();
    expect(sentTo(sent, '/graduation/demote')).toMatchObject({ classId: 'auto' });
    await page.click('[data-mandate-add]');
    await tick();
    const operations = operationsTo(sent, '/mandate/file');
    expect(operations).toHaveLength(2);
    expect(operations[1]).toBe(operations[0]);
    expect(page.find('[data-mandate="m-new-1"]')).toBeNull();
  });

  it('a promoted class held by a refusal remains enabled for demotion', async () => {
    const { page, sent } = await open();
    const sw = page.find('[data-grad="heldauto"] [data-auto]') as HTMLButtonElement | null;
    expect([sw?.disabled, sw?.getAttribute('aria-checked')]).toStrictEqual([false, 'true']);
    expect(page.find('[data-grad="heldauto"] .autosw__lbl')?.textContent).toBe(
      'Held by "Nothing social for A" below',
    );
    await page.click('[data-grad="heldauto"] [data-auto]');
    await tick();
    expect(page.find('[data-promote-form="heldauto"]')).toBeNull();
    expect(sentTo(sent, '/graduation/demote')).toMatchObject({
      classId: 'heldauto',
      expectedRevision: 6,
    });
  });

  it('promotion and mandate dates use the reader timezone', async () => {
    const zone = process.env['TZ'];
    try {
      process.env['TZ'] = 'America/Los_Angeles';
      const behind = await open();
      expect(behind.page.find('[data-grad="auto"] .autosw__lbl')?.textContent).toBe(
        'Auto since 2026-09-19',
      );
      await behind.page.unmount();
      process.env['TZ'] = 'Pacific/Auckland';
      const ahead = await open();
      expect(ahead.page.find('[data-mandate="m-yes"]')?.textContent).toContain('until 2026-10-30');
    } finally {
      process.env['TZ'] = zone;
    }
  });

  it('formatted ceilings submit their amount', async () => {
    const { page, sent } = await open();
    await page.click('[data-grad="ready"] [data-auto]');
    await page.type('[data-promote-form="ready"] [data-promote-ceiling]', '$50');
    await page.type('[data-promote-form="ready"] [data-promote-expiry]', '2026-10-15');
    await page.click('[data-promote-form="ready"] [data-promote-confirm]');
    await tick();
    expect(sentTo(sent, '/graduation/promote')).toMatchObject({
      ceiling: { amountMinor: 5000, currency: 'AUD' },
    });
    await page.type('[data-mandate-label]', 'Up to a thousand');
    await page.type('[data-mandate-ceiling]', '$1,000.50');
    await page.type('[data-mandate-expiry]', '2026-10-31');
    await page.click('[data-mandate-add]');
    await tick();
    expect(sentTo(sent, '/mandate/file')).toMatchObject({
      ceiling: { amountMinor: 100_050, currency: 'AUD' },
    });
  });

  it('a held class names its holding mandate label', async () => {
    const { page } = await open();
    expect(page.find('[data-grad="held"] .autosw__lbl')?.textContent).toBe(
      'Held by "Nothing social for A" below',
    );
  });
  it('falling back to another client withdraws the removed client pending write', async () => {
    let region = BODY;
    const followers = new Set<() => void>();
    const rollup: RollupFloor = {
      follow: (refresh) => {
        followers.add(refresh);
        return () => {
          followers.delete(refresh);
        };
      },
    };
    const gate = gated();
    const { page, sent, signInAgain } = await open(/\/graduation\/demote$/u, {
      code: 'STEP_UP_REQUIRED',
      once: true,
      hold: gate.hold,
      stepUp: steppedUp,
      readRegion: () => region,
      rollup,
    });
    await page.click('[data-grad="auto"] [data-auto]');
    await tick();
    expect(operationsTo(sent, '/graduation/demote')).toHaveLength(1);
    region = {
      ...BODY,
      clients: BODY.clients.filter((one) => one.id !== 'k-a'),
      rows: BODY.rows.filter((one) => one.clientId !== 'k-a'),
      mandates: BODY.mandates.filter((one) => one.clientId !== 'k-a'),
    };
    await act(() => {
      for (const refresh of followers) refresh();
    });
    await tick();
    expect(page.find('[data-section="010"] [data-scope-client]')?.textContent).toBe('Client B');
    gate.release();
    await tick();
    if (page.find('[data-step-up="prompt"]') !== null) {
      await stepUpWith(page);
      await signInAgain();
    }
    expect(
      operationsTo(sent, '/graduation/demote'),
      'Client A must not resend after the scope fell back to B',
    ).toHaveLength(1);
    expect(page.find('[data-step-up="prompt"]')).toBeNull();
    expect(page.find('[data-region-said]')).toBeNull();
  });

  it('choosing another client clears a settled refusal', async () => {
    const { page } = await open(/\/graduation\/demote$/u);
    await page.click('[data-grad="auto"] [data-auto]');
    await tick();
    expect(page.find('[data-region-said]')?.textContent).toContain('VERSION_STALE');
    await page.choose('[data-client-scope] select', 'k-b');
    expect(page.find('[data-region-said]')).toBeNull();
  });

  it('a mandate expiry uses the reader timezone', async () => {
    const zone = process.env['TZ'];
    try {
      process.env['TZ'] = 'Pacific/Auckland';
      const { page } = await open();
      expect(page.find('[data-mandate="m-yes"]')?.textContent).toContain('until 2026-10-30');
    } finally {
      if (zone === undefined) delete process.env['TZ'];
      else process.env['TZ'] = zone;
    }
  });

  it('a ceiling typed with thousands commas files its amount', async () => {
    const { page, sent } = await open();
    await page.type('[data-mandate-label]', 'Up to a thousand');
    await page.type('[data-mandate-ceiling]', '1,000');
    await page.type('[data-mandate-expiry]', '2026-10-31');
    await page.click('[data-mandate-add]');
    await tick();
    expect(sentTo(sent, '/mandate/file')).toMatchObject({
      ceiling: { amountMinor: 100_000, currency: 'AUD' },
    });
  });
});
