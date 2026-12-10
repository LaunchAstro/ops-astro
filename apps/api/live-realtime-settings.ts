// SPDX-License-Identifier: AGPL-3.0-only
//
// The live Realtime settings (#1277, designs/live-board-updates.md "The
// token"). Two, read on their own:
//
// - `LIVE_REALTIME_KEY_ID`: the id the live key has in the project's published
//   key set. Set alone, nothing is minted, and the sign-in verifier still
//   refuses any token under that id (LB-D34). It is set and deployed before the
//   key is imported, and stays set through rollback.
// - `LIVE_REALTIME_SIGNING_KEY`: that key's private half, one P-256 JWK. With
//   it the mint route is mounted; without it the route is absent (404) and
//   pages keep the 30-second floor.
//
// A malformed setting stops start-up with a message naming the setting and
// never its value, as `model-carriage.ts` does.

import { createPrivateKey, type JsonWebKey } from 'node:crypto';
import type { SupabaseVerifierOptions } from './auth/supabase.ts';

type Settings = Readonly<Record<string, string | undefined>>;

export const LIVE_KEY_ID_SETTING = 'LIVE_REALTIME_KEY_ID';
export const LIVE_SIGNING_KEY_SETTING = 'LIVE_REALTIME_SIGNING_KEY';

/** What signs a token, and where the page then joins (`SUPABASE_REALTIME_URL`, `SUPABASE_PUBLISHABLE_KEY`). */
export interface LiveMinting {
  /** The private JWK, its `kid` the key id (the token's header names it). Never logged, never answered. */
  readonly key: JsonWebKey & { readonly kid: string; readonly alg: 'ES256' };
  readonly url: string;
  readonly apiKey: string;
}

export interface LiveRealtimeSettings {
  /** The key id the sign-in verifier refuses; absent when neither setting is set. */
  readonly refusedKeyId?: string;
  /** Present only with the signing key: the mint route is mounted. */
  readonly minting?: LiveMinting;
}

/** An id as Supabase gives a key: no spaces, no punctuation beyond `.`, `_` and `-`. */
const KEY_ID = /^[A-Za-z0-9._-]{8,128}$/u;
const B64URL = /^[A-Za-z0-9_-]+$/u;

/**
 * A `wss://<host>/realtime/v1` address as the URL parser reads it back: no
 * credentials, query or fragment, not even an empty `?` or `#`.
 */
export function isRealtimeUrl(raw: string): boolean {
  if (raw.includes('?') || raw.includes('#')) return false;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  return (
    url.href === raw &&
    url.protocol === 'wss:' &&
    url.hostname !== '' &&
    !url.hostname.includes('*') &&
    url.username === '' &&
    url.password === '' &&
    url.pathname === '/realtime/v1' &&
    url.search === '' &&
    url.hash === ''
  );
}

function privateKeyOf(raw: string): JsonWebKey | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return undefined;
  const jwk = parsed as Record<string, unknown>;
  if (jwk['kty'] !== 'EC' || jwk['crv'] !== 'P-256') return undefined;
  const parts = [jwk['x'], jwk['y'], jwk['d']];
  if (!parts.every((part) => typeof part === 'string' && B64URL.test(part))) return undefined;
  if (jwk['kid'] !== undefined && typeof jwk['kid'] !== 'string') return undefined;
  const key: JsonWebKey = {
    kty: 'EC',
    crv: 'P-256',
    x: String(jwk['x']),
    y: String(jwk['y']),
    d: String(jwk['d']),
    ...(jwk['kid'] === undefined ? {} : { kid: String(jwk['kid']) }),
  };
  try {
    createPrivateKey({ key, format: 'jwk' });
  } catch {
    return undefined;
  }
  return key;
}

/** The live settings, or a throw naming the one that is missing or malformed. */
export function liveRealtimeSettings(settings: Settings): LiveRealtimeSettings {
  const keyId = settings[LIVE_KEY_ID_SETTING] ?? '';
  const signing = settings[LIVE_SIGNING_KEY_SETTING] ?? '';
  if (keyId === '' && signing === '') return {};
  if (!KEY_ID.test(keyId)) {
    throw new Error(
      `${LIVE_KEY_ID_SETTING} must be the live key's id in the project's key set (8 to 128 of A-Z, a-z, 0-9, '.', '_', '-')`,
    );
  }
  if (signing === '') return { refusedKeyId: keyId };
  const key = privateKeyOf(signing);
  if (key === undefined) {
    throw new Error(`${LIVE_SIGNING_KEY_SETTING} must be one P-256 private key as a JWK`);
  }
  if (key['kid'] !== undefined && key['kid'] !== keyId) {
    throw new Error(`${LIVE_SIGNING_KEY_SETTING}'s own kid must be ${LIVE_KEY_ID_SETTING}`);
  }
  const url = settings['SUPABASE_REALTIME_URL'] ?? '';
  if (!isRealtimeUrl(url)) {
    throw new Error("SUPABASE_REALTIME_URL must be the project's wss://…/realtime/v1 address");
  }
  const apiKey = settings['SUPABASE_PUBLISHABLE_KEY'] ?? '';
  if (apiKey === '') throw new Error('SUPABASE_PUBLISHABLE_KEY is needed to join Realtime');
  return {
    refusedKeyId: keyId,
    minting: { key: { ...key, kid: keyId, alg: 'ES256' }, url, apiKey },
  };
}

type SignIn = Omit<SupabaseVerifierOptions, 'onRefusal'>;

/** The composition's sign-in with the live key refused, and with the signing key the mint route. */
export function withLive(
  settings: Settings,
  signIn: SignIn,
): { readonly signIn: SignIn; readonly liveRealtime?: { readonly minting: LiveMinting } } {
  const live = liveRealtimeSettings(settings);
  return {
    signIn:
      live.refusedKeyId === undefined ? signIn : { ...signIn, refusedKeyId: live.refusedKeyId },
    ...(live.minting === undefined ? {} : { liveRealtime: { minting: live.minting } }),
  };
}
