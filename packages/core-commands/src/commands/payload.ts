// SPDX-License-Identifier: AGPL-3.0-only
//
// The register's view of a request (`envelope.ts`): what two attempts under
// one operation id are compared on, and the digest that compares them.

import { timingSafeEqual } from 'node:crypto';
import {
  historicalSecretDigestMatches,
  isHistoricalSecretDigest,
} from '../../../core-records/src/authority/historical-secret-digest.ts';
import { canonicalPayload, payloadDigest } from '../../../core-digest/src/index.ts';
import type { CredentialKeysDecision } from '../../../core-records/src/index.ts';
import { COMMAND_EFFECTS, classOf, type CommandName } from '../../../core-wire/src/index.ts';
import type { UncheckedRequest } from './requests.ts';

/** A body that carries a secret (C31): no refusal or digest puts its value where it can be read back. */
export const SEALED_BODIES: ReadonlySet<string> = new Set(['secret.set']);

/**
 * A command whose refused audit row keeps no attempted value: a sealed body, and a voice app
 * copy, whose every field may hold a client's answer text. Its digest is as any other body's.
 */
export const UNKEPT_ATTEMPTS: ReadonlySet<string> = new Set([
  ...SEALED_BODIES,
  'questionnaire.import',
  'reference.import',
  'reference.upload_start',
  'reference.upload_complete',
  'reference.upload_parts',
  'reference.annotate',
]);

/** Whether the effects admit client data or a person; an unknown command also withholds values. */
function holdsPrivateData(command: string): boolean {
  if (!Object.hasOwn(COMMAND_EFFECTS, command)) return true;
  return classOf(COMMAND_EFFECTS[command as CommandName]) !== 'made-up-safe';
}

/**
 * Facts the server records on a refusal rather than values a caller wrote: the delegation an
 * agent's refused decision came through, and what a refused report's spend came to.
 */
const SERVER_FACTS: ReadonlySet<string> = new Set(['delegationId', 'observedMinor', 'costMinor']);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

/** A value no text can ride in: a finite number, or an identifier in its canonical form. */
const textless = (value: unknown): boolean =>
  (typeof value === 'number' && Number.isFinite(value)) ||
  (typeof value === 'string' && UUID.test(value));

/**
 * What a refused audit row keeps of the fields an attempt carried. An unkept command keeps
 * nothing. A client-data or invitation command keeps the field names alone, as `{ keys: [...] }`, sorted,
 * never their values: a value sent to it may be a client's own text, and the audit chain is
 * kept and copied far longer than the record it was meant for. Beside the names it keeps a
 * server fact's value, and only where that value can hold no text, whoever sent it. Every
 * other command keeps names and values, for spoof forensics.
 */
export function keptAttempt(
  command: string,
  attempted: Readonly<Record<string, unknown>> | undefined,
): Readonly<Record<string, unknown>> | null {
  if (attempted === undefined || UNKEPT_ATTEMPTS.has(command)) return null;
  if (!holdsPrivateData(command)) return attempted;
  return namesBeside(attempted, (key, value) => SERVER_FACTS.has(key) && textless(value));
}

/** A read's attempted fields are all caller input, including numbers and identifiers. */
export function keptReadAttempt(
  attempted: Readonly<Record<string, unknown>> | undefined,
): Readonly<Record<string, unknown>> | null {
  return attempted === undefined ? null : { keys: Object.keys(attempted).toSorted() };
}

/**
 * What a model call's refused broker event keeps of its detail: every value no text can ride in
 * (the call, the message, the amounts held and observed) and the names of the rest. An operation
 * the caller named may be text no catalogue holds; the call's own row keeps its key.
 */
export function keptRefusedDetail(
  detail: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
  return namesBeside(detail, (_key, value) => textless(value));
}

/** The sorted names of every entry, with the values `keep` allows beside them. */
function namesBeside(
  entries: Readonly<Record<string, unknown>>,
  keep: (key: string, value: unknown) => boolean,
): Readonly<Record<string, unknown>> {
  const kept = Object.entries(entries).filter(([key, value]) => keep(key, value));
  return { ...Object.fromEntries(kept), keys: Object.keys(entries).toSorted() };
}

/**
 * The part of a request the register compares, which is everything except the
 * identity itself. Two requests differing only in their `operation_id` are two
 * attempts, not a conflict; two differing anywhere else under one identity are
 * the conflict `OPERATION_ID_REUSED` names.
 */
export function comparablePayload(request: UncheckedRequest): Readonly<Record<string, unknown>> {
  const { operationId: _identity, ...rest } = request;
  return rest;
}

/** Who a request's digest is bound to: the transaction's business and the caller's actor. */
export interface DigestOwner {
  readonly businessId: string;
  readonly actorId: string;
}

/** A request's digest, and whether a sealed value went unkeyed because no keyring is held. */
export interface Digested {
  readonly digest: string;
  readonly unkeyed: boolean;
}

/** The sealed value's canonical text, or none when the body has no value to protect. */
function sealedValue(request: UncheckedRequest): string | undefined {
  if (!SEALED_BODIES.has(request.command) || !Object.hasOwn(request, 'value')) return undefined;
  return canonicalPayload(request['value'] ?? null);
}

/** Names a sealed body's digest input; no request carries it, and every request carries `command`. */
const SEALED_SHAPE = 'ops-astro/sealed-body-digest/v1';

/**
 * A sealed body's digest, its value replaced: the body sits under `body`
 * beside `sealed`, with no `command` at the top, so it never canonicalises to
 * any plain body, a body whose value is this wrapper included (S2413-1).
 */
const withValue = (request: UncheckedRequest, value: unknown): string =>
  payloadDigest({ sealed: SEALED_SHAPE, body: { ...comparablePayload(request), value } });

/**
 * The digest the register and the audit keep for a request. Every command but
 * a sealed one digests as it always has. A sealed body's value, whatever its
 * JSON kind, is replaced by its MAC under the keyring's active key, bound to
 * the business and the actor, so a reader of the rows cannot check a guess
 * without a key the database does not hold. With no keyring the value is
 * replaced by a mark that holds nothing of it, and the caller refuses.
 */
export function requestDigest(
  owner: DigestOwner,
  request: UncheckedRequest,
  keys: CredentialKeysDecision,
): Digested {
  const value = sealedValue(request);
  if (value === undefined)
    return { digest: payloadDigest(comparablePayload(request)), unkeyed: false };
  if (!keys.ok) return { digest: withValue(request, { unkeyed: true }), unkeyed: true };
  const valueMac = keys.keys.valueMac(owner.businessId, owner.actorId, value);
  return { digest: withValue(request, { valueMac }), unkeyed: false };
}

const same = (one: string, other: string): boolean =>
  one.length === other.length && timingSafeEqual(Buffer.from(one), Buffer.from(other));

/**
 * Whether a stored digest that differs from this request's is still the same
 * sealed request: digested under another key this process still holds, or
 * before sealed values were keyed (the plain digest, recomputed here and
 * never written). Any other command, or no match, is a different request.
 */
export function storedDigestMatches(
  owner: DigestOwner,
  request: UncheckedRequest,
  keys: CredentialKeysDecision,
  stored: string,
): boolean {
  if (isHistoricalSecretDigest(stored)) {
    if (request.command !== 'secret.set' || !keys.ok) return false;
    const matches = (candidate: string) =>
      historicalSecretDigestMatches(owner, candidate, stored, keys.keys);
    if (matches(payloadDigest(comparablePayload(request)))) return true;
    const value = sealedValue(request);
    return (
      value !== undefined &&
      keys.keys.valueMacMatches(owner.businessId, owner.actorId, value, (valueMac) =>
        matches(withValue(request, { valueMac })),
      )
    );
  }
  const value = sealedValue(request);
  if (value === undefined) return false;
  const held =
    keys.ok &&
    keys.keys.valueMacMatches(owner.businessId, owner.actorId, value, (valueMac) =>
      same(withValue(request, { valueMac }), stored),
    );
  return held || same(payloadDigest(comparablePayload(request)), stored);
}
