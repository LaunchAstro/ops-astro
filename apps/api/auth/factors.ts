// SPDX-License-Identifier: AGPL-3.0-only
//
// The sign-in provider's second-factor calls (C59): list the verified
// factors, enrol an authenticator app, prove a code, remove a factor. GoTrue's MFA endpoints, called with the
// person's own access token, so the provider applies its own rules to the
// person and this server holds no provider admin key for them.
//
// Every answer is distrusted until it is shaped (TR-SEC4R-5): one fixed
// destination, no redirect followed, a time limit, a size limit read off the
// stream rather than off a header, and a schema per call. Anything else is a
// `ProviderFault`, never a partial success, and the fault names only its kind:
// the provider's own words, which could carry anything, go nowhere.

import type {
  EnrolAnswer,
  FactorProvider,
  FactorSession,
  ProviderAnswer,
  ProviderFault,
} from '../../../packages/core-commands/src/index.ts';
import { enrolAgain } from './enrol-again.ts';
import { qrImage } from './factor-qr.ts';
import { orSlow } from './or-slow.ts';

export interface GoTrueFactorOptions {
  /** GoTrue's own URL, `GOTRUE_URL`. The only destination this adapter calls. */
  readonly baseUrl: string;
  /** Milliseconds before a call is abandoned as slow. */
  readonly timeoutMs?: number;
  /** Bytes of answer read before it is abandoned as oversized. */
  readonly maxBytes?: number;
  /** Injected for tests; the platform's `fetch` otherwise. */
  readonly fetch?: typeof fetch;
  /** The hosted project's publishable key, sent as `apikey`: public; absent, none. */
  readonly projectKey?: string;
}

const DEFAULT_TIMEOUT_MS = 5000;
const DEFAULT_MAX_BYTES = 16 * 1024;
// GoTrue's user carries the login's metadata beside its factors, and that
// metadata is the person's own and may be large; one megabyte bounds it
// without refusing an ordinary login. Only `GET /user` reads to this bound.
const USER_MAX_BYTES = 1024 * 1024;
// An enrol's QR runs to a megabyte of characters (`factor-qr.ts`), and the
// enrol alone reads to twice that, so the QR's own bound is the one met.
const ENROL_MAX_BYTES = 2 * 1024 * 1024;

type Json = Readonly<Record<string, unknown>>;

/**
 * One request to the provider: its answer unread, or a fault if none came.
 * With no access token it carries no bearer (the refresh grant, `refresh.ts`).
 * Told apart by `fault`, never by `instanceof Response`: the local server's
 * `@hono/node-server` replaces the global `Response` once it serves, and the
 * platform `fetch` still answers with the native one (#2291).
 */
type Request = (
  method: 'GET' | 'POST' | 'DELETE',
  path: string,
  accessToken: string | undefined,
  body?: Json,
) => Promise<Response | { readonly fault: ProviderFault }>;

/** One call to the provider, its answer shaped to a JSON object or a fault. */
type Call = (
  method: 'GET' | 'POST' | 'DELETE',
  path: string,
  accessToken: string,
  body?: Json,
) => Promise<ProviderAnswer<Json>>;

/** How long a call may take and how much of an answer is read. */
interface Limits {
  readonly timeoutMs: number;
  readonly maxBytes: number;
}

export function createGoTrueFactors(options: GoTrueFactorOptions): FactorProvider {
  const limits = {
    timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    maxBytes: options.maxBytes ?? DEFAULT_MAX_BYTES,
  };
  const request = requestGoTrue(options, limits.timeoutMs);
  const call = callGoTrue(request, limits);
  const readUser = callGoTrue(request, { ...limits, maxBytes: USER_MAX_BYTES });
  const readEnrol = callGoTrue(request, { ...limits, maxBytes: ENROL_MAX_BYTES });
  return {
    verifiedFactors: (accessToken) => factorsOf(readUser, accessToken, 'verified'),
    enrol: enrolAgain({
      enrol: (accessToken) => enrol(readEnrol, accessToken),
      unfinished: (accessToken) => factorsOf(readUser, accessToken, 'unverified'),
      remove: (accessToken, factorId) => remove(call, accessToken, factorId),
    }),
    verify: (accessToken, factorId, code) => verify(call, accessToken, factorId, code),
    remove: (accessToken, factorId) => remove(call, accessToken, factorId),
    signOut: (accessToken, scope) => signOut(request, limits, accessToken, scope),
  };
}

export function requestGoTrue(options: GoTrueFactorOptions, timeoutMs: number): Request {
  const base = new URL(options.baseUrl);
  const send = options.fetch ?? fetch;

  return async (method, path, accessToken, body) => {
    // The path is built here from fixed segments and provider ids already
    // shaped by the caller; the origin is the configured one, never the answer's.
    // GoTrue may be served under a path (`/auth/v1` on a hosted project), so
    // the call's path is appended to the base's, never put in its place.
    const url = new URL(`${base.pathname.replace(/\/+$/u, '')}${path}`, base);
    if (url.origin !== base.origin) return { fault: 'refused' };
    try {
      return await send(url, {
        method,
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
        headers: {
          ...(accessToken === undefined ? {} : { authorization: `Bearer ${accessToken}` }),
          'content-type': 'application/json',
          accept: 'application/json',
          ...(options.projectKey === undefined ? {} : { apikey: options.projectKey }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch (cause) {
      return { fault: isTimeout(cause) ? 'slow' : 'unreachable' };
    }
  };
}

function callGoTrue(request: Request, limits: Limits): Call {
  return async (method, path, accessToken, body) => {
    const response = await request(method, path, accessToken, body);
    if ('fault' in response) return { ok: false, fault: response.fault };
    const read = await readBounded(response, limits.maxBytes, limits.timeoutMs);
    if ('fault' in read) return { ok: false, fault: read.fault };
    let parsed: unknown;
    try {
      parsed = JSON.parse(read.text);
    } catch {
      return { ok: false, fault: 'malformed' };
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return { ok: false, fault: 'malformed' };
    }
    // A 4xx is the provider saying no (a wrong code, an expired challenge);
    // it is not a fault in the answer, and it is not a success either.
    if (response.status >= 400 && response.status < 500) return { ok: false, fault: 'refused' };
    if (!response.ok) return { ok: false, fault: 'unreachable' };
    return { ok: true, value: parsed as Json };
  };
}

// GoTrue lists a login's factors on its user (`factors`, left out when none).
// Only `wanted` ones' ids are kept; an entry not shaped as a factor refuses all.
async function factorsOf(
  call: Call,
  accessToken: string,
  wanted: 'verified' | 'unverified',
): Promise<ProviderAnswer<readonly string[]>> {
  const answer = await call('GET', '/user', accessToken);
  if (!answer.ok) return answer;
  const factors = answer.value['factors'] ?? [];
  if (!Array.isArray(factors)) return { ok: false, fault: 'malformed' };
  const ids: string[] = [];
  for (const factor of factors as unknown[]) {
    if (typeof factor !== 'object' || factor === null) return { ok: false, fault: 'malformed' };
    const { id, status } = factor as Json;
    if (!isFactorId(id) || typeof status !== 'string') return { ok: false, fault: 'malformed' };
    if (status === wanted) ids.push(id);
  }
  return { ok: true, value: ids };
}

// A factor id the answer carries is kept when the rest is refused: the
// provider issued that factor, and the act reports it.
async function enrol(call: Call, accessToken: string): Promise<EnrolAnswer> {
  const answer = await call('POST', '/factors', accessToken, { factor_type: 'totp' });
  if (!answer.ok) return answer;
  const id = answer.value['id'];
  if (!isFactorId(id)) return { ok: false, fault: 'malformed' };
  const totp = answer.value['totp'];
  const { qr_code: qrCode, secret, uri } = (typeof totp === 'object' ? (totp ?? {}) : {}) as Json;
  const image = qrImage(qrCode);
  if (image === undefined || !isBoundedText(secret, 128) || !isBoundedText(uri, 1024)) {
    return { ok: false, fault: 'malformed', strayFactorId: id };
  }
  return { ok: true, value: { factorId: id, qrCode: image, secret, uri } };
}

async function verify(
  call: Call,
  accessToken: string,
  factorId: string,
  code: string,
): Promise<ProviderAnswer<FactorSession>> {
  // The code leaves only in the verify request; every earlier failure is unsent.
  if (!isFactorId(factorId)) return { ok: false, fault: 'unsent' };
  const challenge = await call('POST', `/factors/${factorId}/challenge`, accessToken, {});
  const challengeId = challenge.ok ? challenge.value['id'] : undefined;
  if (!isFactorId(challengeId)) return { ok: false, fault: 'unsent' };
  const verified = await call('POST', `/factors/${factorId}/verify`, accessToken, {
    challenge_id: challengeId,
    code,
  });
  if (!verified.ok) return verified;
  const access = verified.value['access_token'];
  const refresh = verified.value['refresh_token'];
  const expiresIn = verified.value['expires_in'];
  if (
    !isBoundedText(access, 8192) ||
    !isBoundedText(refresh, 512) ||
    !Number.isSafeInteger(expiresIn) ||
    (expiresIn as number) <= 0
  ) {
    return { ok: false, fault: 'malformed' };
  }
  return {
    ok: true,
    value: { accessToken: access, refreshToken: refresh, expiresIn: expiresIn as number },
  };
}

async function remove(
  call: Call,
  accessToken: string,
  factorId: string,
): Promise<ProviderAnswer<void>> {
  if (!isFactorId(factorId)) return { ok: false, fault: 'refused' };
  const answer = await call('DELETE', `/factors/${factorId}`, accessToken);
  if (!answer.ok) return answer;
  return answer.value['id'] === factorId
    ? { ok: true, value: undefined }
    : { ok: false, fault: 'malformed' };
}

// GoTrue's sign-out (C58): done is a 204 and nothing else, with nothing in
// its body. A 200, a body of any kind or a refusal is not a sign-out.
async function signOut(
  request: Request,
  limits: Limits,
  accessToken: string,
  scope: 'local' | 'others',
): Promise<ProviderAnswer<void>> {
  if (scope !== 'local' && scope !== 'others') return { ok: false, fault: 'refused' };
  const response = await request('POST', `/logout?scope=${scope}`, accessToken);
  if ('fault' in response) return { ok: false, fault: response.fault };
  const read = await readBounded(response, limits.maxBytes, limits.timeoutMs);
  if ('fault' in read) return { ok: false, fault: read.fault };
  if (response.status >= 400 && response.status < 500) return { ok: false, fault: 'refused' };
  if (response.status !== 204) return { ok: false, fault: 'unreachable' };
  return read.text === '' ? { ok: true, value: undefined } : { ok: false, fault: 'malformed' };
}

/** A provider identifier: the shape the `second_factors` row will accept. */
function isFactorId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,64}$/u.test(value);
}

export function isBoundedText(value: unknown, limit: number): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= limit;
}

export function isTimeout(cause: unknown): boolean {
  return cause instanceof Error && (cause.name === 'TimeoutError' || cause.name === 'AbortError');
}

/**
 * The body, up to `maxBytes`, counted as it arrives: a `content-length` is the
 * sender's claim and a chunked answer has none.
 */
export async function readBounded(
  response: Response,
  maxBytes: number,
  timeoutMs: number,
): Promise<{ readonly text: string } | { readonly fault: 'oversized' | 'slow' | 'unreachable' }> {
  const reader = response.body?.getReader();
  if (reader === undefined) return { text: '' };
  const chunks: Uint8Array[] = [];
  let total = 0;
  const deadline = Date.now() + timeoutMs;
  try {
    for (;;) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) return { fault: 'slow' };
      // One chunk at a time, each raced against what is left of the deadline.
      // oxlint-disable-next-line no-await-in-loop
      const next = await orSlow(reader.read(), remaining);
      if (next === 'slow') return { fault: 'slow' };
      if (next.done) break;
      total += next.value.byteLength;
      if (total > maxBytes) return { fault: 'oversized' };
      chunks.push(next.value);
    }
  } catch (cause) {
    return { fault: isTimeout(cause) ? 'slow' : 'unreachable' };
  } finally {
    reader.cancel().catch(() => {});
  }
  return { text: new TextDecoder().decode(Buffer.concat(chunks)) };
}
