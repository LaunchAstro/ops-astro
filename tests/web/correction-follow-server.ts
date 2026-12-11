// SPDX-License-Identifier: AGPL-3.0-only
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { json } from './perspective-support.tsx';
import { V1, refusal } from './sidebar-corrections-support.tsx';

const ITEM = {
  correctionId: 'c-1',
  taskId: '22222222-2222-4222-8222-222222222222',
  approver: null,
  versionId: V1,
  pageUrl: 'https://agencyastro.com/about',
  word: 'alongside',
  replacement: 'beside',
  requestedAt: '2026-10-18T01:00:00.000Z',
};

const RECEIPT = {
  receiptId: 'r-1',
  step: 'publish',
  outcome: 'live',
  recordedAt: '2026-10-18T01:05:00.000Z',
  commit: '0a1b2c3d4e5f',
  deploymentId: 'dpl_7sodhsq',
  beforeCapture: { text: 'We work alongside the teams.', clipped: false },
  afterCapture: { text: 'We work beside the teams.', clipped: true },
};

/**
 * One business's API: the list answers `listed`, each read of c-1 takes the
 * next state in `states` (the last repeating) with a check good for
 * `verifiedForMs`, and every call is kept.
 */
export function api(
  businessKey: string,
  listed: readonly string[],
  states: readonly string[] = [],
  verifiedForMs = 60_000,
) {
  const calls: { path: string; body: Record<string, unknown> }[] = [];
  const fetch = ((url: string | URL, init?: RequestInit) => {
    const at = String(url);
    if (at.includes('/live?') || at.endsWith('/live'))
      return Promise.resolve(new Response(null, { status: 503 }));
    const path = at.slice(at.indexOf(`/api/b/${businessKey}`) + `/api/b/${businessKey}`.length);
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    calls.push({ path, body });
    const reads = calls.filter((call) => call.path === '/live_correction/read').length;
    const state = states[Math.min(reads, states.length) - 1] ?? 'requested';
    if (path === '/live_correction/list') {
      const corrections = listed.map((one, nth) => ({
        ...ITEM,
        correctionId: `c-${String(nth + 1)}`,
        state: one,
      }));
      return Promise.resolve(json({ ok: true, corrections }));
    }
    if (path === '/live_correction/read') {
      const correction = { correctionId: 'c-1', state, approver: 'Grace Hopper', versionId: V1 };
      return Promise.resolve(json({ ok: true, correction: { ...correction, verifiedForMs } }));
    }
    if (path === '/live_correction/receipts') {
      return Promise.resolve(json({ ok: true, correctionId: 'c-1', receipts: [RECEIPT] }));
    }
    if (path === '/live_correction/decide') return Promise.resolve(json({ recordId: 'c-1' }));
    return Promise.resolve(refusal('NOT_FOUND', 404));
  }) as unknown as typeof globalThis.fetch;
  const client = new OperationsClient({ origin: '', businessKey, signedIn: true, fetch });
  const sent = (path: string) => calls.filter((call) => call.path === path);
  return { client, sent };
}

/**
 * Alpha's API whose answers wait until released, newest call first or in any
 * order the test names: the list answers one accepted correction, and each
 * read answers the state queued for it.
 */
export function heldApi(businessKey: string, states: readonly string[]) {
  const waiting: (() => void)[] = [];
  let reads = 0;
  const fetch = ((url: string | URL) => {
    const at = String(url);
    if (at.includes('/live?') || at.endsWith('/live'))
      return Promise.resolve(new Response(null, { status: 503 }));
    const answer = at.endsWith('/live_correction/list')
      ? json({ ok: true, corrections: [{ ...ITEM, state: 'accepted' }] })
      : json({
          ok: true,
          correction: {
            correctionId: 'c-1',
            state: states[reads++] ?? 'accepted',
            approver: 'Grace Hopper',
            versionId: V1,
          },
        });
    return new Promise<Response>((resolve) => {
      waiting.push(() => {
        resolve(answer);
      });
    });
  }) as unknown as typeof globalThis.fetch;
  const client = new OperationsClient({ origin: '', businessKey, signedIn: true, fetch });
  return { client, waiting };
}
