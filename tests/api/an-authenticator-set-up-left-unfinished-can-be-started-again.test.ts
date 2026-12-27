// SPDX-License-Identifier: AGPL-3.0-only
//
// C59: GoTrue v2.192.0 refuses a second enrolment while an unfinished one of
// the same name stands (`mfa_factor_name_conflict`), for about five minutes,
// and an eleventh whatever its name. So a set-up begun, left and begun again
// clears the login's own unfinished factors and asks once more. A verified
// factor is never removed. The stand-in keeps GoTrue's rules as they were
// seen on the pinned image. No request leaves the test process.
import { expect, it } from 'vitest';
import { createGoTrueFactors } from '../../apps/api/auth/factors.ts';
import { gotrueQrSvg } from './gotrue-qr-svg.ts';

const BASE = 'http://identity.invalid/auth/v1';

interface Held {
  readonly id: string;
  readonly status: string;
}

/** GoTrue for one login: its factors, and what it was asked, in order. */
function gotrue(start: readonly Held[], options: { readonly keeps?: boolean } = {}) {
  let held = [...start];
  let made = 0;
  const asked: string[] = [];
  const answer = (method: string, path: string): Response => {
    if (method === 'GET' && path === '/user') {
      return Response.json({ id: 'user-one', factors: held });
    }
    if (method === 'DELETE') {
      const id = path.replace('/factors/', '');
      if (options.keeps === true) return Response.json({ msg: 'no' }, { status: 422 });
      held = held.filter((factor) => factor.id !== id);
      return Response.json({ id });
    }
    if (held.length > 0) {
      return Response.json({ error_code: 'mfa_factor_name_conflict' }, { status: 422 });
    }
    made += 1;
    const id = `factor-new-${String(made)}`;
    held.push({ id, status: 'unverified' });
    const totp = { qr_code: gotrueQrSvg(1000), secret: 'S', uri: 'otpauth://totp/x' };
    return Response.json({ id, type: 'totp', totp });
  };
  const fetch: typeof globalThis.fetch = (input, init) => {
    const path = String(input).slice(BASE.length);
    const token = new Headers(init?.headers).get('authorization');
    asked.push(`${String(init?.method)} ${path} ${String(token)}`);
    return Promise.resolve(answer(String(init?.method), path));
  };
  const provider = createGoTrueFactors({ baseUrl: BASE, fetch });
  return { provider, asked, held: () => held };
}

it('C59: a set-up begun and left twelve times is issued each time and leaves one unfinished factor', async () => {
  const service = gotrue([]);
  for (let time = 1; time <= 12; time += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one set-up after another
    const answer = await service.provider.enrol('person-token');
    expect(answer.ok && answer.value.factorId).toBe(`factor-new-${String(time)}`);
  }
  expect(service.held()).toEqual([{ id: 'factor-new-12', status: 'unverified' }]);
});

it('C59: a first set-up asks the provider once and removes nothing', async () => {
  const service = gotrue([]);
  expect((await service.provider.enrol('person-token')).ok).toBe(true);
  expect(service.asked).toEqual(['POST /factors Bearer person-token']);
});

it("C59: starting again removes the login's own unfinished factors alone, with its own token", async () => {
  const service = gotrue([
    { id: 'factor-done', status: 'verified' },
    { id: 'factor-left', status: 'unverified' },
  ]);
  // The provider refuses it still, as a finished factor stands.
  expect(await service.provider.enrol('person-token')).toEqual({ ok: false, fault: 'refused' });
  expect(service.held()).toEqual([{ id: 'factor-done', status: 'verified' }]);
  expect(service.asked).toEqual([
    'POST /factors Bearer person-token',
    'GET /user Bearer person-token',
    'DELETE /factors/factor-left Bearer person-token',
    'POST /factors Bearer person-token',
  ]);
});

it('C59: a refusal with nothing unfinished to clear is not asked again', async () => {
  const service = gotrue([{ id: 'factor-done', status: 'verified' }]);
  expect(await service.provider.enrol('person-token')).toEqual({ ok: false, fault: 'refused' });
  expect(service.asked).toEqual([
    'POST /factors Bearer person-token',
    'GET /user Bearer person-token',
  ]);
});

it('C59: an unfinished factor the provider will not remove ends the set-up as refused', async () => {
  const service = gotrue([{ id: 'factor-left', status: 'unverified' }], { keeps: true });
  expect(await service.provider.enrol('person-token')).toEqual({ ok: false, fault: 'refused' });
  expect(service.asked).toHaveLength(3);
});
