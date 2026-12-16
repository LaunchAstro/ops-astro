// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
/* eslint-disable max-lines -- one stub server, the cases that share it */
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
  NOW,
  steppedUp,
  stepUpWith,
  tick,
} from './graduation-fixture.tsx';
import { bodyOf, commands, gated, operationsTo, sentTo } from './graduation-replies.ts';
import type { Mounted } from './mount.tsx';

const { BODY, opened, open } = graduationScreen();

const REVOKE_CONFIRMED = '[data-confirm="revoke-mandate"] [data-act="revoke"] button';
const REVOKE_KEPT = '[data-confirm="revoke-mandate"] [data-act="keep"] button';

afterEach(async () => {
  for (const page of opened.splice(0)) {
    // eslint-disable-next-line no-await-in-loop -- one page at a time
    if (page.host.isConnected) await page.unmount();
  }
});

/** A rollup floor the case moves by hand: `reread` reads the region again. */
function followed(): { readonly rollup: RollupFloor; readonly reread: () => Promise<void> } {
  const followers = new Set<() => void>();
  return {
    rollup: {
      follow: (refresh) => {
        followers.add(refresh);
        return () => {
          followers.delete(refresh);
        };
      },
    },
    reread: async () => {
      await act(() => {
        for (const refresh of followers) refresh();
      });
      await tick();
    },
  };
}

/** A field's value as drawn, or undefined when it is not on the page. */
const valueOf = (page: Mounted, selector: string): string | undefined =>
  page.host.querySelector<HTMLInputElement | HTMLSelectElement>(selector)?.value;

/** Every filing sent, its body as sent. */
const filingsIn = (sent: readonly string[]): Record<string, unknown>[] =>
  commands(sent)
    .filter((call) => call.includes('/mandate/file'))
    .map((call) => bodyOf(call));

const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/u;

// eslint-disable-next-line max-lines-per-function -- one stub server, the cases that share it
describe('Connections & signal: client scope bar, graduation and standing approvals', () => {
  it('owner check: choose a client, file a standing approval with a limit and expiry, then revoke it', async () => {
    const { page, sent } = await open();
    await page.choose('[data-client-scope] select', 'k-b');
    await page.type('[data-mandate-label]', 'Posts for B under five hundred dollars');
    await page.choose('[data-mandate-scope]', 'social.*');
    await page.type('[data-mandate-ceiling]', '500');
    await page.type('[data-mandate-expiry]', '2026-10-31');
    await page.click('[data-mandate-add]');
    await tick();
    const filed = sentTo(sent, '/mandate/file');
    expect(filed).toMatchObject({
      clientId: 'k-b',
      classes: ['social.*'],
      refuses: false,
      ceiling: { amountMinor: 50_000, currency: 'AUD' },
      label: 'Posts for B under five hundred dollars',
    });
    // The one form the command takes: a time that reads back as itself.
    const expiry = String(filed['expiresAt']);
    expect(new Date(expiry).toISOString()).toBe(expiry);
    expect(Date.parse(expiry)).toBeGreaterThan(NOW);

    // The filed approval is on the card list, and the revoke ends that one.
    expect(page.find('[data-mandate="m-new"]')?.textContent).toContain(
      'Posts for B under five hundred dollars',
    );
    await page.click('[data-mandate="m-new"] [data-mandate-revoke]');
    await page.click(REVOKE_CONFIRMED);
    await tick();
    expect(sentTo(sent, '/mandate/revoke')).toMatchObject({
      mandateId: 'm-new',
      expectedRevision: 1,
    });
    expect(page.find('[data-mandate="m-new"]')).toBeNull();
    expect(page.find('[data-mandate="m-b"]')).not.toBeNull();
  });

  it('each row shows its state chip, its reason, the three counts and its note', async () => {
    const { page } = await open();
    const ready = page.find('[data-grad="ready"]');
    expect(ready?.querySelector('[data-grad-state]')?.textContent).toBe('Clears the bar');
    expect([...(ready?.querySelectorAll('.grad__n') ?? [])].map((n) => n.textContent)).toEqual([
      '30 approved',
      '1 edited',
      '0 rejected',
    ]);
    expect(ready?.textContent).toContain('since 2026-08-01');
    expect(ready?.querySelector('.grad__note')?.textContent).toBe(
      'Every post this month went out as drafted.',
    );
    expect(page.find('[data-grad="auto"] [data-grad-state]')?.textContent).toBe(
      'Running unattended',
    );
    expect(page.find('[data-grad="none"]')?.textContent).toContain('No decisions on record.');
    expect(page.find('[data-grad="none"] .grad__note')).toBeNull();
  });

  it('the switch moves promoted and ready only, disabled with its reason otherwise', async () => {
    const { page, sent } = await open();
    const sw = (id: string): HTMLButtonElement | null =>
      page.find(`[data-grad="${id}"] [data-auto]`) as HTMLButtonElement | null;
    expect([sw('ready')?.disabled, sw('ready')?.getAttribute('aria-checked')]).toStrictEqual([
      false,
      'false',
    ]);
    expect([sw('auto')?.disabled, sw('auto')?.getAttribute('aria-checked')]).toStrictEqual([
      false,
      'true',
    ]);
    const reasons: Record<string, string> = {
      held: 'Held by "Nothing social for A" below',
      short: '12 approved so far',
      mixed: '4 rejected',
      ceiling: 'Ceiling: Draft',
      audience: 'The client reads it',
      none: 'Never proposed here',
    };
    for (const [id, why] of Object.entries(reasons)) {
      expect(sw(id)?.disabled, id).toBe(true);
      expect(page.find(`[data-grad="${id}"] [data-grad-why]`)?.textContent).toBe(why);
    }
    const calls = sent.length;
    await page.click('[data-grad="short"] [data-auto]');
    await tick();
    expect(sent.length).toBe(calls);
  });

  it('one select drives all three sections, and choosing a client sends nothing', async () => {
    const { page, sent } = await open();
    expect(page.find('[data-grad="ready"]')).not.toBeNull();
    expect(page.find('[data-grad="bready"]')).toBeNull();
    expect(page.find('[data-mandate="m-b"]')).toBeNull();
    for (const section of ['010', '011', '012']) {
      expect(page.find(`[data-section="${section}"] [data-scope-client]`)?.textContent).toBe(
        'Client A',
      );
    }
    const calls = sent.length;
    await page.choose('[data-client-scope] select', 'k-b');
    await tick();
    expect(sent.length).toBe(calls);
    expect(page.find('[data-grad="bready"]')).not.toBeNull();
    expect(page.find('[data-grad="ready"]')).toBeNull();
    expect(page.find('[data-mandate="m-b"]')).not.toBeNull();
    expect(page.find('[data-mandate="m-yes"]')).toBeNull();
    for (const section of ['010', '011', '012']) {
      expect(page.find(`[data-section="${section}"] [data-scope-client]`)?.textContent).toBe(
        'Client B',
      );
    }
    expect(page.find('[data-client-scope]')?.textContent).toContain('describes one client');
  });

  it('promoting asks for its ceiling and expiry and sends the row revision; demoting sends one command', async () => {
    const { page, sent } = await open();
    await page.click('[data-grad="ready"] [data-auto]');
    expect(commands(sent)).toHaveLength(0);
    expect(page.find('[data-promote-form="ready"]')).not.toBeNull();
    await page.click('[data-promote-form="ready"] [data-promote-confirm]');
    await tick();
    expect(commands(sent)).toHaveLength(0);
    await page.type('[data-promote-form="ready"] [data-promote-ceiling]', '25.50');
    await page.type('[data-promote-form="ready"] [data-promote-expiry]', '2026-10-15');
    await page.click('[data-promote-form="ready"] [data-promote-confirm]');
    await tick();
    expect(sentTo(sent, '/graduation/promote')).toMatchObject({
      classId: 'ready',
      ceiling: { amountMinor: 2550, currency: 'AUD' },
      expectedRevision: 3,
    });

    await page.click('[data-grad="auto"] [data-auto]');
    await tick();
    expect(sentTo(sent, '/graduation/demote')).toMatchObject({
      classId: 'auto',
      expectedRevision: 5,
    });
  });

  it('a refused command shows its refusal, and the region is read again', async () => {
    const { page, sent } = await open(/\/graduation\/demote$/u);
    const reads = sent.filter((call) => call.includes('/connection/graduation')).length;
    await page.click('[data-grad="auto"] [data-auto]');
    await tick();
    expect(page.find('[data-section="010"] [role="alert"]')?.textContent).toContain(
      'VERSION_STALE',
    );
    expect(page.find('[data-section="010"] [role="alert"]')?.textContent).toContain(
      'Read the region again',
    );
    expect(sent.filter((call) => call.includes('/connection/graduation')).length).toBe(reads + 1);
  });

  it('a refusal is drawn as a refusal and names the classes it holds', async () => {
    const { page } = await open();
    const refusal = page.find('[data-mandate="m-no"]');
    expect(refusal?.classList.contains('ps--no')).toBe(true);
    expect(refusal?.textContent).toContain('refusal');
    expect(refusal?.textContent).toContain('social.*');
    const approval = page.find('[data-mandate="m-yes"]');
    expect(approval?.classList.contains('ps--no')).toBe(false);
    expect(approval?.textContent).toContain('$500.00');
    expect(page.find('[data-grad="held"]')?.textContent).toContain('Held by a sentence');
  });

  it('nothing files until the sentence, ceiling and expiry are set; a refusal carries no ceiling', async () => {
    const { page, sent } = await open();
    await page.click('[data-mandate-add]');
    expect(commands(sent)).toHaveLength(0);
    expect(document.activeElement).toBe(page.find('[data-mandate-label]'));
    await page.type('[data-mandate-label]', 'No ceiling yet');
    await page.type('[data-mandate-expiry]', '2026-10-31');
    await page.click('[data-mandate-add]');
    expect(commands(sent)).toHaveLength(0);
    expect(document.activeElement).toBe(page.find('[data-mandate-ceiling]'));
    await page.click('[data-mandate-refuses]');
    expect((page.find('[data-mandate-ceiling]') as HTMLInputElement | null)?.disabled).toBe(true);
    await page.click('[data-mandate-add]');
    await tick();
    expect(sentTo(sent, '/mandate/file')).toMatchObject({
      refuses: true,
      ceiling: null,
      classes: ['*'],
    });
  });

  it('channels and exceptions draw made-up rows marked mock, and act on nothing', async () => {
    const { page, sent } = await open();
    const before = sent.length;
    for (const [section, rows] of [
      ['011', '.chan__row'],
      ['012', '.exc__row'],
    ] as const) {
      const mock = page.find(`[data-section="${section}"] [data-provenance="mock"]`);
      expect(mock?.querySelector('.mocktag')?.textContent).toBe('Mock');
      expect(mock?.querySelectorAll(rows).length).toBeGreaterThan(0);
      const controls = [...(mock?.querySelectorAll('button') ?? [])];
      expect(controls.length).toBeGreaterThan(0);
      expect(controls.every((one) => one.disabled)).toBe(true);
    }
    // Real data never carries the mark.
    expect(page.find('[data-section="010"] [data-provenance="mock"]')).toBeNull();
    expect(sent).toHaveLength(before);
  });
  it('revoking a standing approval waits on a confirmation that names its sentence; keeping it sends nothing', async () => {
    const { page, sent } = await open();
    await page.click('[data-mandate="m-yes"] [data-mandate-revoke]');
    await tick();
    expect(commands(sent)).toHaveLength(0);
    expect(page.find('[data-confirm="revoke-mandate"]')?.textContent).toContain('Sentence m-yes');
    await page.click(REVOKE_KEPT);
    await tick();
    expect(page.find('[data-confirm="revoke-mandate"]')).toBeNull();
    expect(commands(sent)).toHaveLength(0);
    await page.click('[data-mandate="m-yes"] [data-mandate-revoke]');
    await page.click(REVOKE_CONFIRMED);
    await tick();
    expect(commands(sent)).toHaveLength(1);
    expect(sentTo(sent, '/mandate/revoke')).toMatchObject({
      mandateId: 'm-yes',
      expectedRevision: 1,
    });
  });

  it('revoking a refusal names the classes it will stop holding before anything is sent', async () => {
    const { page, sent } = await open();
    await page.click('[data-mandate="m-no"] [data-mandate-revoke]');
    await tick();
    expect(commands(sent)).toHaveLength(0);
    const confirm = page.find('[data-confirm="revoke-mandate"]')?.textContent ?? '';
    expect(confirm).toContain('Nothing social for A');
    expect(confirm).toContain('Class held');
  });

  it('a write refused for a fresh sign-in asks for the code and sends once more when stepped up', async () => {
    const codes: string[] = [];
    const { page, sent, signInAgain } = await open(/\/graduation\/demote$/u, {
      code: 'STEP_UP_REQUIRED',
      once: true,
      stepUp: async (code) => {
        codes.push(code);
        return await Promise.resolve({ ok: true, sessionId: 'stepped' });
      },
    });
    await page.click('[data-grad="auto"] [data-auto]');
    await tick();
    expect(page.find('[data-step-up="prompt"]')).not.toBeNull();
    await page.type('[data-step-up="code"]', '123456');
    await page.click('[data-step-up="confirm"]');
    await tick();
    expect(codes).toEqual(['123456']);
    await signInAgain();
    expect(commands(sent).filter((call) => call.includes('/graduation/demote'))).toHaveLength(2);
    expect(page.find('[data-step-up="prompt"]')).toBeNull();
  });

  it('a refused filing keeps its sentence and a refused promote keeps its form open', async () => {
    const { page, sent } = await open(/\/(mandate\/file|graduation\/promote)$/u, {});
    await page.type('[data-mandate-label]', 'Kept after a refusal');
    await page.type('[data-mandate-ceiling]', '500');
    await page.type('[data-mandate-expiry]', '2026-10-31');
    await page.click('[data-mandate-add]');
    await tick();
    expect(commands(sent)).toHaveLength(1);
    expect((page.find('[data-mandate-label]') as HTMLInputElement | null)?.value).toBe(
      'Kept after a refusal',
    );
    await page.click('[data-grad="ready"] [data-auto]');
    await page.type('[data-promote-form="ready"] [data-promote-ceiling]', '25');
    await page.type('[data-promote-form="ready"] [data-promote-expiry]', '2026-10-15');
    await page.click('[data-promote-form="ready"] [data-promote-confirm]');
    await tick();
    expect(commands(sent)).toHaveLength(2);
    expect(
      (page.find('[data-promote-form="ready"] [data-promote-ceiling]') as HTMLInputElement | null)
        ?.value,
    ).toBe('25');
  });

  it('a filing that succeeds clears the sentence', async () => {
    const { page, sent } = await open();
    await page.type('[data-mandate-label]', 'Cleared once filed');
    await page.type('[data-mandate-ceiling]', '500');
    await page.type('[data-mandate-expiry]', '2026-10-31');
    await page.click('[data-mandate-add]');
    await tick();
    expect(commands(sent)).toHaveLength(1);
    expect((page.find('[data-mandate-label]') as HTMLInputElement | null)?.value).toBe('');
  });

  it('the controls that write are disabled while a write is in flight', async () => {
    const gate: { release?: () => void } = {};
    const hold = new Promise<void>((resolve) => {
      gate.release = resolve;
    });
    const { page } = await open(undefined, { hold });
    await page.click('[data-grad="auto"] [data-auto]');
    await tick();
    const disabled = (selector: string): boolean | undefined =>
      page.host.querySelector<HTMLButtonElement>(selector)?.disabled;
    expect(disabled('[data-mandate-add]')).toBe(true);
    expect(disabled('[data-grad="ready"] [data-auto]')).toBe(true);
    expect(disabled('[data-mandate="m-yes"] [data-mandate-revoke]')).toBe(true);
    gate.release?.();
    await tick();
    expect(disabled('[data-mandate-add]')).toBe(false);
  });

  it('a filing whose answer is lost goes again under the same operation, so it files once', async () => {
    const { page, sent } = await open(undefined, { lose: /\/mandate\/file$/u });
    await page.type('[data-mandate-label]', 'Approve posts');
    await page.type('[data-mandate-ceiling]', '500');
    await page.type('[data-mandate-expiry]', '2026-10-31');
    await page.click('[data-mandate-add]');
    await tick();
    await page.click('[data-mandate-add]');
    await tick();
    const files = commands(sent).filter((call) => call.includes('/mandate/file'));
    expect(files).toHaveLength(2);
    expect(bodyOf(files[1])['operationId']).toBe(bodyOf(files[0])['operationId']);
  });

  it('a write held for a fresh sign-in is withdrawn when the scope bar moves to another client', async () => {
    const { page, sent, signInAgain } = await open(/\/graduation\/demote$/u, {
      code: 'STEP_UP_REQUIRED',
      once: true,
      stepUp: async () => await Promise.resolve({ ok: true, sessionId: 'stepped' }),
    });
    await page.click('[data-grad="auto"] [data-auto]');
    await tick();
    expect(page.find('[data-step-up="prompt"]')).not.toBeNull();
    await page.choose('[data-client-scope] select', 'k-b');
    await tick();
    expect(page.find('[data-step-up="prompt"]')).toBeNull();
    expect(page.find('[data-region-said]')).toBeNull();
    await signInAgain();
    expect(commands(sent).filter((call) => call.includes('/graduation/demote'))).toHaveLength(1);
  });

  it('cancelling a promotion held for a fresh sign-in withdraws it, so nothing files later', async () => {
    const { page, sent, signInAgain } = await open(/\/graduation\/promote$/u, {
      code: 'STEP_UP_REQUIRED',
      once: true,
      stepUp: async () => await Promise.resolve({ ok: true, sessionId: 'stepped' }),
    });
    await page.click('[data-grad="ready"] [data-auto]');
    await page.type('[data-promote-form="ready"] [data-promote-ceiling]', '25');
    await page.type('[data-promote-form="ready"] [data-promote-expiry]', '2026-10-15');
    await page.click('[data-promote-form="ready"] [data-promote-confirm]');
    await tick();
    expect(page.find('[data-step-up="prompt"]')).not.toBeNull();
    await page.click('[data-promote-form="ready"] [data-promote-cancel]');
    await tick();
    expect(page.find('[data-step-up="prompt"]')).toBeNull();
    await signInAgain();
    expect(commands(sent).filter((call) => call.includes('/graduation/promote'))).toHaveLength(1);
  });

  it('an open revoke confirmation cannot be pressed while another write is in flight', async () => {
    const gate: { release?: () => void } = {};
    const hold = new Promise<void>((resolve) => {
      gate.release = resolve;
    });
    const { page, sent } = await open(undefined, { hold });
    await page.click('[data-mandate="m-yes"] [data-mandate-revoke]');
    await page.click('[data-grad="auto"] [data-auto]');
    await tick();
    expect(page.host.querySelector<HTMLButtonElement>(REVOKE_CONFIRMED)?.disabled).toBe(true);
    gate.release?.();
    await tick();
    await page.click(REVOKE_CONFIRMED);
    await tick();
    expect(sentTo(sent, '/mandate/revoke')).toMatchObject({ mandateId: 'm-yes' });
  });

  it('the sentence cannot be edited while its filing is in flight, so no newer draft is lost', async () => {
    const gate: { release?: () => void } = {};
    const hold = new Promise<void>((resolve) => {
      gate.release = resolve;
    });
    const { page } = await open(undefined, { hold });
    await page.type('[data-mandate-label]', 'First rule');
    await page.type('[data-mandate-ceiling]', '500');
    await page.type('[data-mandate-expiry]', '2026-10-31');
    await page.click('[data-mandate-add]');
    await tick();
    const label = (): HTMLInputElement | null =>
      page.host.querySelector<HTMLInputElement>('[data-mandate-label]');
    expect(label()?.disabled).toBe(true);
    gate.release?.();
    await tick();
    expect(label()?.disabled).toBe(false);
  });

  it('a held write and its refusal do not cross to another business', async () => {
    const { page, sent, as } = await open(/\/graduation\/demote$/u, {
      code: 'STEP_UP_REQUIRED',
      once: true,
      stepUp: async () => await Promise.resolve({ ok: true, sessionId: 'stepped' }),
    });
    await page.click('[data-grad="auto"] [data-auto]');
    await tick();
    expect(page.find('[data-step-up="prompt"]')).not.toBeNull();
    await as('bravo', 'bravo:a@x:0');
    expect(page.find('[data-step-up="prompt"]')).toBeNull();
    expect(page.find('[data-region-said]')).toBeNull();
    expect(sent.some((call) => call.startsWith('/api/b/bravo/connection/graduation'))).toBe(true);
    await as('bravo', 'bravo:a@x:0');
    expect(commands(sent).filter((call) => call.includes('/graduation/demote'))).toHaveLength(1);
  });

  it('a held write and its refusal do not cross to another person in the same business', async () => {
    const { page, sent, as } = await open(/\/graduation\/demote$/u, {
      code: 'STEP_UP_REQUIRED',
      once: true,
      stepUp: async () => await Promise.resolve({ ok: true, sessionId: 'stepped' }),
    });
    await page.click('[data-grad="auto"] [data-auto]');
    await tick();
    expect(page.find('[data-step-up="prompt"]')).not.toBeNull();
    await as('alpha', 'alpha:b@x:0');
    expect(page.find('[data-step-up="prompt"]')).toBeNull();
    expect(page.find('[data-region-said]')).toBeNull();
    await as('alpha', 'alpha:b@x:0');
    expect(commands(sent).filter((call) => call.includes('/graduation/demote'))).toHaveLength(1);
  });

  it('a lost filing refused for a fresh sign-in on its retry goes again under its operation once stepped up, so it files once', async () => {
    const { page, sent, signInAgain } = await open(/\/mandate\/file$/u, {
      code: 'STEP_UP_REQUIRED',
      once: true,
      after: 1,
      lose: /\/mandate\/file$/u,
      stepUp: steppedUp,
    });
    await fillApproval(page);
    await page.click('[data-mandate-add]');
    await tick();
    await page.click('[data-mandate-add]');
    await tick();
    expect(page.find('[data-step-up="prompt"]')).not.toBeNull();
    await stepUpWith(page);
    await signInAgain();
    const operations = operationsTo(sent, '/mandate/file');
    expect(operations).toHaveLength(3);
    expect(new Set(operations).size).toBe(1);
    expect(page.find('[data-mandate="m-new"]')?.textContent).toContain('Approve posts');
    expect(page.find('[data-mandate="m-new-1"]')).toBeNull();
  });

  it('a lost filing refused for a fresh sign-in keeps its operation when pressed again', async () => {
    const { page, sent } = await open(/\/mandate\/file$/u, {
      code: 'STEP_UP_REQUIRED',
      once: true,
      after: 1,
      lose: /\/mandate\/file$/u,
      stepUp: steppedUp,
    });
    await fillApproval(page);
    await page.click('[data-mandate-add]');
    await tick();
    await page.click('[data-mandate-add]');
    await tick();
    await page.click('[data-step-up="cancel"]');
    await tick();
    await page.click('[data-mandate-add]');
    await tick();
    const operations = operationsTo(sent, '/mandate/file');
    expect(operations).toHaveLength(3);
    expect(new Set(operations).size).toBe(1);
    expect(page.find('[data-mandate="m-new-1"]')).toBeNull();
  });

  it('a fresh filing refused for a fresh sign-in goes again under its operation once stepped up', async () => {
    const { page, sent, signInAgain } = await open(/\/mandate\/file$/u, {
      code: 'STEP_UP_REQUIRED',
      once: true,
      stepUp: steppedUp,
    });
    await fillApproval(page);
    await page.click('[data-mandate-add]');
    await tick();
    await stepUpWith(page);
    await signInAgain();
    const operations = operationsTo(sent, '/mandate/file');
    expect(operations).toHaveLength(2);
    expect(operations[1]).toBe(operations[0]);
    expect(page.find('[data-mandate="m-new"]')?.textContent).toContain('Approve posts');
  });

  it('cancelling an unsent promotion form keeps another write held for a fresh sign-in', async () => {
    const { page, sent, signInAgain } = await open(/\/mandate\/revoke$/u, {
      code: 'STEP_UP_REQUIRED',
      once: true,
      stepUp: steppedUp,
    });
    await page.click('[data-grad="ready"] [data-auto]');
    expect(page.find('[data-promote-form="ready"]')).not.toBeNull();
    await page.click('[data-mandate="m-yes"] [data-mandate-revoke]');
    await page.click(REVOKE_CONFIRMED);
    await tick();
    expect(page.find('[data-step-up="prompt"]')).not.toBeNull();
    await page.click('[data-promote-form="ready"] [data-promote-cancel]');
    await tick();
    expect(page.find('[data-promote-form="ready"]')).toBeNull();
    expect(page.find('[data-step-up="prompt"]')).not.toBeNull();
    expect(page.find('[data-region-said]')?.textContent).toContain('STEP_UP_REQUIRED');
    await stepUpWith(page);
    await signInAgain();
    expect(commands(sent).filter((call) => call.includes('/mandate/revoke'))).toHaveLength(2);
    expect(commands(sent).filter((call) => call.includes('/graduation/promote'))).toHaveLength(0);
    expect(page.find('[data-mandate="m-yes"]')).toBeNull();
  });

  it('a lost revoke refused for a fresh sign-in on its retry revokes under its operation once stepped up (SC2-F1)', async () => {
    const { page, sent, signInAgain } = await open(undefined, {
      register: /\/mandate\/revoke$/u,
      lose: /\/mandate\/revoke$/u,
      stepUp: steppedUp,
    });
    await page.click('[data-mandate="m-yes"] [data-mandate-revoke]');
    await page.click(REVOKE_CONFIRMED);
    await tick();
    expect(page.find('[data-step-up="prompt"]')).toBeNull();
    await page.click('[data-mandate="m-yes"] [data-mandate-revoke]');
    await page.click(REVOKE_CONFIRMED);
    await tick();
    expect(page.find('[data-step-up="prompt"]')).not.toBeNull();
    await stepUpWith(page);
    await signInAgain();
    await tick();
    const operations = operationsTo(sent, '/mandate/revoke');
    expect(operations).toHaveLength(3);
    expect(new Set(operations).size).toBe(1);
    expect(page.find('[data-mandate="m-yes"]')).toBeNull();
    expect(page.find('[data-step-up="prompt"]')).toBeNull();
  });

  it('a lost filing still withheld once stepped up, its new factor ahead of the database clock, keeps its operation and files once (SC3-F1)', async () => {
    const { page, sent, signInAgain } = await open(undefined, {
      register: /\/mandate\/file$/u,
      ages: true,
      ahead: 1,
      lose: /\/mandate\/file$/u,
      stepUp: steppedUp,
    });
    await fillApproval(page);
    await page.click('[data-mandate-add]');
    await tick();
    expect(page.find('[data-mandate="m-new"]')).not.toBeNull();
    await page.click('[data-mandate-add]');
    await tick();
    expect(page.find('[data-step-up="prompt"]')).not.toBeNull();
    await stepUpWith(page);
    await signInAgain();
    await tick();
    expect(page.find('[data-mandate="m-new-1"]')).toBeNull();
    expect(page.find('[data-region-said]')?.textContent).toContain('STEP_UP_REQUIRED');
    await page.click('[data-mandate-add]');
    await tick();
    const operations = operationsTo(sent, '/mandate/file');
    expect(operations).toHaveLength(4);
    expect(new Set(operations).size).toBe(1);
    expect(page.find('[data-mandate="m-new-1"]')).toBeNull();
    expect((page.find('[data-mandate-label]') as HTMLInputElement | null)?.value).toBe('');
  });

  // Sol's proof on #1381 (round 1), retitled by what it proves; its body is Sol's.
  it('a withdrawn step-up resend cannot draw its late refusal under another client', async () => {
    const gate = gated();
    const { page, sent, signInAgain } = await open(/\/graduation\/demote$/u, {
      code: 'STEP_UP_REQUIRED',
      stepUp: steppedUp,
      resendHold: gate.hold,
    });
    await page.click('[data-grad="auto"] [data-auto]');
    await tick();
    expect(page.find('[data-step-up="prompt"]')).not.toBeNull();
    await stepUpWith(page);
    await signInAgain();
    expect(operationsTo(sent, '/graduation/demote')).toHaveLength(2);
    await page.choose('[data-client-scope] select', 'k-b');
    expect(page.find('[data-region-said]')).toBeNull();
    gate.release();
    await tick();
    expect(page.find('[data-section="010"] [data-scope-client]')?.textContent).toBe('Client B');
    expect(page.find('[data-region-said]'), 'The withdrawn resend belongs to Client A').toBeNull();
  });
  it('a demote refused for a fresh sign-in after the scope bar moved opens no prompt, and nothing resends it', async () => {
    const gate = gated();
    const { page, sent, signInAgain } = await open(/\/graduation\/demote$/u, {
      code: 'STEP_UP_REQUIRED',
      once: true,
      hold: gate.hold,
      stepUp: steppedUp,
    });
    await page.click('[data-grad="auto"] [data-auto]');
    await tick();
    await page.choose('[data-client-scope] select', 'k-b');
    gate.release();
    await tick();
    expect(page.find('[data-step-up="prompt"]')).toBeNull();
    expect(page.find('[data-region-said]')).toBeNull();
    await signInAgain();
    expect(commands(sent).filter((call) => call.includes('/graduation/demote'))).toHaveLength(1);
  });
  it('a promotion refused for a fresh sign-in after its form was cancelled opens no prompt, and nothing resends it', async () => {
    const gate = gated();
    const { page, sent, signInAgain } = await open(/\/graduation\/promote$/u, {
      code: 'STEP_UP_REQUIRED',
      once: true,
      hold: gate.hold,
      stepUp: steppedUp,
    });
    await page.click('[data-grad="ready"] [data-auto]');
    await page.type('[data-promote-form="ready"] [data-promote-ceiling]', '25');
    await page.type('[data-promote-form="ready"] [data-promote-expiry]', '2026-10-15');
    await page.click('[data-promote-form="ready"] [data-promote-confirm]');
    await tick();
    await page.click('[data-promote-form="ready"] [data-promote-cancel]');
    gate.release();
    await tick();
    expect(page.find('[data-promote-form="ready"]')).toBeNull();
    expect(page.find('[data-step-up="prompt"]')).toBeNull();
    await signInAgain();
    expect(commands(sent).filter((call) => call.includes('/graduation/promote'))).toHaveLength(1);
  });

  /* eslint-disable oxc/no-map-spread, unicorn/no-array-reverse -- the reviewer's proof, kept as written */
  it('an outage cannot restore Client A’s standing mandate fields into Client B and file them there', async () => {
    const outage = { down: false };
    let region = BODY;
    const { page, sent } = await open(/\/mandate\/file$/u, {
      once: true,
      outage,
      readRegion: () => region,
    });
    await page.type('[data-mandate-label]', 'Authority for Client A only');
    await page.type('[data-mandate-ceiling]', '500');
    await page.type('[data-mandate-expiry]', '2026-10-31');
    outage.down = true;
    await page.click('[data-mandate-add]');
    await tick();
    expect(sentTo(sent, '/mandate/file')).toMatchObject({
      clientId: 'k-a',
      label: 'Authority for Client A only',
    });
    expect(page.find('[data-graduation] [data-outcome="unavailable"]')).not.toBeNull();
    region = {
      ...BODY,
      clients: BODY.clients
        .map((client) =>
          client.id === 'k-b' ? { ...client, label: 'A newly alphabetised client' } : client,
        )
        .reverse(),
    };
    outage.down = false;
    await page.click('[data-graduation] [data-outcome="unavailable"] button');
    await tick();
    // The draft comes back, so the press below files a typed form, not an empty one.
    expect(valueOf(page, '[data-mandate-label]')).toBe('Authority for Client A only');
    await page.click('[data-mandate-add]');
    await tick();
    const transferred = commands(sent).filter((call) => {
      const body = bodyOf(call);
      return (
        call.includes('/mandate/file') &&
        body['clientId'] === 'k-b' &&
        body['label'] === 'Authority for Client A only'
      );
    });
    expect(transferred, 'Restored financial authority must stay with Client A').toEqual([]);
  });
  /* eslint-enable oxc/no-map-spread, unicorn/no-array-reverse */

  // eslint-disable-next-line max-lines-per-function -- the reviewer's proof, with Client B's own draft before it
  it('a restored Client A mandate draft cannot be filed for the fallback Client B', async () => {
    const outage = { down: false };
    let region = BODY;
    const { page, sent } = await open(/\/mandate\/file$/u, {
      once: true,
      outage,
      readRegion: () => region,
    });
    // Client B's own draft, so the fallback has a typed form to restore.
    await page.choose('[data-client-scope] select', 'k-b');
    await page.type('[data-mandate-label]', 'Authority for Client B');
    await page.type('[data-mandate-ceiling]', '200');
    await page.type('[data-mandate-expiry]', '2026-10-30');
    await page.choose('[data-client-scope] select', 'k-a');
    await page.type('[data-mandate-label]', 'Authority for Client A only');
    await page.type('[data-mandate-ceiling]', '500');
    await page.type('[data-mandate-expiry]', '2026-10-31');
    outage.down = true;
    await page.click('[data-mandate-add]');
    await tick();
    expect(sentTo(sent, '/mandate/file')).toMatchObject({
      clientId: 'k-a',
      label: 'Authority for Client A only',
    });
    expect(page.find('[data-graduation] [data-outcome="unavailable"]')).not.toBeNull();
    region = {
      ...BODY,
      clients: BODY.clients.filter((client) => client.id !== 'k-a'),
      rows: BODY.rows.filter((one) => one.clientId !== 'k-a'),
      mandates: BODY.mandates.filter((one) => one.clientId !== 'k-a'),
    };
    outage.down = false;
    await page.click('[data-graduation] [data-outcome="unavailable"] button');
    await tick();
    expect(page.find('[data-section="010"] [data-scope-client]')?.textContent).toBe('Client B');
    expect(valueOf(page, '[data-mandate-label]')).toBe('Authority for Client B');
    await page.click('[data-mandate-add]');
    await tick();
    expect(filingsIn(sent).at(-1)).toMatchObject({
      clientId: 'k-b',
      label: 'Authority for Client B',
    });
    const transferred = commands(sent).filter((call) => {
      const body = bodyOf(call);
      return (
        call.includes('/mandate/file') &&
        body['clientId'] === 'k-b' &&
        body['label'] === 'Authority for Client A only'
      );
    });
    expect(transferred, 'Client A financial authority must not be restored into Client B').toEqual(
      [],
    );
  });

  it('a reread outage after a refused filing or promotion keeps the typed forms', async () => {
    const outage = { down: false };
    const { page } = await open(/\/(mandate\/file|graduation\/promote)$/u, { outage });
    const value = (selector: string): string | undefined => valueOf(page, selector);
    const outageThenRetry = async (press: string): Promise<void> => {
      outage.down = true;
      await page.click(press);
      await tick();
      expect(page.find('[data-graduation] [data-outcome="unavailable"]')).not.toBeNull();
      outage.down = false;
      await page.click('[data-graduation] [data-outcome="unavailable"] button');
      await tick();
    };
    await page.choose('[data-client-scope] select', 'k-b');
    await page.type('[data-mandate-label]', 'Kept through an outage');
    await page.type('[data-mandate-ceiling]', '500');
    await page.type('[data-mandate-expiry]', '2026-10-31');
    await outageThenRetry('[data-mandate-add]');
    expect(value('[data-client-scope] select')).toBe('k-b');
    expect(value('[data-mandate-label]')).toBe('Kept through an outage');
    expect(value('[data-mandate-ceiling]')).toBe('500');

    await page.click('[data-grad="bready"] [data-auto]');
    await page.type('[data-promote-form="bready"] [data-promote-ceiling]', '25');
    await page.type('[data-promote-form="bready"] [data-promote-expiry]', '2026-10-15');
    await outageThenRetry('[data-promote-form="bready"] [data-promote-confirm]');
    expect(value('[data-promote-form="bready"] [data-promote-ceiling]')).toBe('25');
    expect(value('[data-promote-form="bready"] [data-promote-expiry]')).toBe('2026-10-15');
    expect(value('[data-mandate-label]')).toBe('Kept through an outage');
  });

  it('recovery after an outage keeps the chosen client and the open promotion', async () => {
    const outage = { down: false };
    const { rollup, reread } = followed();
    const { page } = await open(undefined, { outage, rollup });
    await page.choose('[data-client-scope] select', 'k-b');
    await page.click('[data-grad="bready"] [data-auto]');
    await page.type('[data-promote-form="bready"] [data-promote-ceiling]', '25');
    outage.down = true;
    await reread();
    expect(page.find('[data-graduation] [data-outcome="unavailable"]')).not.toBeNull();
    outage.down = false;
    await page.click('[data-graduation] [data-outcome="unavailable"] button');
    await tick();
    expect(valueOf(page, '[data-client-scope] select')).toBe('k-b');
    expect(page.find('[data-section="010"] [data-scope-client]')?.textContent).toBe('Client B');
    expect(valueOf(page, '[data-promote-form="bready"] [data-promote-ceiling]')).toBe('25');
  });

  it('a lost filing’s retry sends the same operation and the same draft', async () => {
    const { page, sent } = await open(undefined, { lose: /\/mandate\/file$/u });
    await fillApproval(page);
    await page.click('[data-mandate-add]');
    await tick();
    await page.click('[data-mandate-add]');
    await tick();
    const [first, again] = filingsIn(sent);
    expect(first?.['draftId']).toMatch(UUID);
    expect(again?.['draftId']).toBe(first?.['draftId']);
    expect(again?.['operationId']).toBe(first?.['operationId']);
  });

  it('a filing answered ok means the next filing carries a new draft', async () => {
    const { page, sent } = await open();
    await fillApproval(page);
    await page.click('[data-mandate-add]');
    await tick();
    expect(valueOf(page, '[data-mandate-label]')).toBe('');
    await fillApproval(page);
    await page.click('[data-mandate-add]');
    await tick();
    const [first, next] = filingsIn(sent);
    expect(first?.['draftId']).toMatch(UUID);
    expect(next?.['draftId']).toMatch(UUID);
    expect(next?.['draftId']).not.toBe(first?.['draftId']);
  });

  it('a filing refused as already made starts a new draft; a stale refusal keeps it', async () => {
    const { page, sent } = await open(/\/mandate\/file$/u, {
      code: 'TRANSITION_NOT_PERMITTED',
      once: true,
    });
    await fillApproval(page);
    await page.click('[data-mandate-add]');
    await tick();
    expect(page.find('[data-region-said]')?.textContent).toContain('TRANSITION_NOT_PERMITTED');
    expect(valueOf(page, '[data-mandate-label]')).toBe('');
    await fillApproval(page);
    await page.click('[data-mandate-add]');
    await tick();
    const [made, fresh] = filingsIn(sent);
    expect(fresh?.['draftId']).toMatch(UUID);
    expect(fresh?.['draftId']).not.toBe(made?.['draftId']);

    const stale = await open(/\/mandate\/file$/u, { once: true });
    await fillApproval(stale.page);
    await stale.page.click('[data-mandate-add]');
    await tick();
    expect(valueOf(stale.page, '[data-mandate-label]')).toBe('Approve posts');
    await stale.page.click('[data-mandate-add]');
    await tick();
    const [refused, retried] = filingsIn(stale.sent);
    expect(refused?.['draftId']).toMatch(UUID);
    expect(retried?.['draftId']).toBe(refused?.['draftId']);
  });

  it('a filing refused because its draft was filed with other values keeps the form and files it under a new draft', async () => {
    const { page, sent } = await open(/\/mandate\/file$/u, {
      code: 'FIELD_VALUE_INVALID',
      names: ['draftId'],
      once: true,
    });
    await fillApproval(page);
    await page.click('[data-mandate-add]');
    await tick();
    expect(valueOf(page, '[data-mandate-label]')).toBe('Approve posts');
    await page.click('[data-mandate-add]');
    await tick();
    const [refused, again] = filingsIn(sent);
    expect(again?.['label']).toBe('Approve posts');
    expect(again?.['draftId']).toMatch(UUID);
    expect(again?.['draftId']).not.toBe(refused?.['draftId']);
  });

  it('Client A’s draft is never sent for Client B', async () => {
    const { page, sent } = await open(undefined, { lose: /\/mandate\/file$/u });
    await fillApproval(page);
    await page.click('[data-mandate-add]');
    await tick();
    await page.choose('[data-client-scope] select', 'k-b');
    expect(valueOf(page, '[data-mandate-label]')).toBe('');
    await page.type('[data-mandate-label]', 'Approve posts');
    await page.type('[data-mandate-ceiling]', '500');
    await page.type('[data-mandate-expiry]', '2026-10-31');
    await page.click('[data-mandate-add]');
    await tick();
    await page.choose('[data-client-scope] select', 'k-a');
    expect(valueOf(page, '[data-mandate-label]')).toBe('Approve posts');
    await page.click('[data-mandate-add]');
    await tick();
    const filings = filingsIn(sent);
    const forA = filings.filter((one) => one['clientId'] === 'k-a').map((one) => one['draftId']);
    const forB = filings.filter((one) => one['clientId'] === 'k-b').map((one) => one['draftId']);
    expect(forA).toHaveLength(2);
    expect(forB).toHaveLength(1);
    expect(forA[0]).toMatch(UUID);
    expect(forA[1]).toBe(forA[0]);
    expect(forB[0]).toMatch(UUID);
    expect(forB).not.toContain(forA[0]);
  });
});
