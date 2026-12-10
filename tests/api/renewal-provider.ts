// SPDX-License-Identifier: AGPL-3.0-only
//
// The sign-in provider as the session-renewal proofs stand it in
// (`renewal-world.ts`): a refresh grant that rotates as GoTrue does (each
// refresh token answers once, with the session's claims signed again and a
// new refresh token), which a case may hold, refuse or fault, and the account
// routes' provider, which only signs out.

import { randomUUID } from 'node:crypto';
import type { RenewalOptions } from '../../apps/api/auth/renewal-custody.ts';
import type {
  FactorProvider,
  FactorSession,
  ProviderAnswer,
} from '../../packages/core-commands/src/index.ts';
import { ACCEPTANCE_ISSUER } from '../acceptance/world.ts';
import { signBearer } from '../support/sign-in.ts';

export const now = (): number => Math.floor(Date.now() / 1000);

/** The refresh tokens the provider was asked with, in order. */
export const asked: string[] = [];

/** Each live refresh token and the session claims it refreshes. */
const live = new Map<string, Readonly<Record<string, unknown>>>();

/** How long a token the provider mints lives; a case may shorten it. */
let mintedLife = 3600;

/** The provider's next answers, replacing its rotation until the case ends. */
let answering: ((refreshToken: string) => Promise<ProviderAnswer<FactorSession>>) | undefined;

/** Answer the refresh grant with `next` (a refusal, a fault, a gate) for the rest of the case. */
export function provideWith(
  next: (refreshToken: string) => Promise<ProviderAnswer<FactorSession>>,
): void {
  answering = next;
}

/** Tokens the provider mints from now on live `seconds`. */
export function mintFor(seconds: number): void {
  mintedLife = seconds;
}

/** Each spent refresh token and the one that replaced it, for the reuse window. */
const spent = new Map<string, string>();

/**
 * The provider's own rotation: a live refresh token answers once with the
 * same session's claims and a new refresh token. A spent one, inside the
 * provider's reuse window, answers with the session's live refresh token and
 * rotates nothing (another tab's refresh a moment earlier); any other is refused.
 */
export async function rotateAtProvider(
  refreshToken: string,
): Promise<ProviderAnswer<FactorSession>> {
  let active = refreshToken;
  while (spent.has(active)) active = spent.get(active) ?? '';
  const claims = live.get(active);
  if (claims === undefined) return { ok: false, fault: 'refused' };
  const accessToken = await signBearer({ ...claims, iat: now(), exp: now() + mintedLife });
  if (active !== refreshToken) {
    return { ok: true, value: { accessToken, refreshToken: active, expiresIn: mintedLife } };
  }
  live.delete(active);
  const next = issueRefresh(claims);
  spent.set(active, next);
  return { ok: true, value: { accessToken, refreshToken: next, expiresIn: mintedLife } };
}

/** A refresh token the provider will honour for `claims`'s session. */
export function issueRefresh(claims: Readonly<Record<string, unknown>>): string {
  const token = `refresh-${randomUUID()}`;
  live.set(token, claims);
  return token;
}

export const refresh: RenewalOptions['refresh'] = async (refreshToken) => {
  asked.push(refreshToken);
  return await (answering ?? rotateAtProvider)(refreshToken);
};

/** The provider calls the account routes made, by name: only sign-out answers here. */
export const factorCalls: string[] = [];

/**
 * The account routes' provider: a sign-out it confirms, and no factor. The
 * factor acts are not these cases'; every other call is refused.
 */
export const factors: FactorProvider = {
  verifiedFactors: async () => await Promise.resolve({ ok: true, value: [] }),
  enrol: async () => await Promise.resolve({ ok: false, fault: 'refused' }),
  verify: async () => await Promise.resolve({ ok: false, fault: 'refused' }),
  remove: async () => await Promise.resolve({ ok: false, fault: 'refused' }),
  signOut: async (_token, scope) => {
    factorCalls.push(`signOut ${scope}`);
    return await Promise.resolve({ ok: true, value: undefined });
  },
};

/** One provider session's claims, as GoTrue signs them. */
export function claimsFor(
  subject: string,
  options: {
    readonly sessionId?: string;
    readonly signedInAt?: number;
    readonly exp?: number;
    readonly totp?: number;
  } = {},
): Readonly<Record<string, unknown>> {
  return {
    sub: subject,
    aud: 'authenticated',
    iss: ACCEPTANCE_ISSUER,
    role: 'authenticated',
    iat: now(),
    exp: options.exp ?? now() + 600,
    aal: options.totp === undefined ? 'aal1' : 'aal2',
    session_id: options.sessionId ?? randomUUID(),
    amr: [
      { method: 'password', timestamp: options.signedInAt ?? now() - 60 },
      ...(options.totp === undefined ? [] : [{ method: 'totp', timestamp: options.totp }]),
    ],
  };
}

/** Put the provider back as each case finds it. */
export function resetProvider(): void {
  asked.length = 0;
  factorCalls.length = 0;
  answering = undefined;
  mintedLife = 3600;
}
