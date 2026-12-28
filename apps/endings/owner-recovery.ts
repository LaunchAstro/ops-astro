// SPDX-License-Identifier: AGPL-3.0-only
//
// The way back for the one named owner (#4075), first in each pass: a request
// lives ten minutes, and the pass's other jobs wait on the provider one after
// another. The requests are read and this worker's own word is kept through
// four functions on a login of its own (`way-back-store.ts`); the act runs on
// the application's login inside the business. The provider's step it leaves
// owed is taken by the same pass.
//
// Before it reads a request it tries what the act needs and writes what it
// found (`ops.owner_recovery_worker`), so the owner's command can say whether
// a reset would be carried out by the worker as it really runs. A key that is
// missing or not the one that was placed stops the way back alone: nothing is
// changed, and everybody else's endings go on.

import {
  carryOutOwnerRecovery,
  ownerStands,
  sealOwnerReset,
  type RecoveryRequest,
} from '../../packages/core-commands/src/index.ts';
import {
  isPlacedKey,
  ownerResetKeyFrom,
  type Database,
  type OwnerResetKey,
  type OwnerResetKeyFault,
} from '../../packages/core-records/src/index.ts';
import type { Named, WayBackStore } from './way-back-store.ts';

/** A fault in one of two words, by its kind and never by its text, which can carry an address. */
type Fault = 'database' | 'other';
type Said =
  'ready' | OwnerResetKeyFault | 'wrong-audit-key' | 'owner-changed' | 'helper-silent' | Fault;
/**
 * What one pass came to. `no-login`: this worker was given none for it and left it alone;
 * `malformed-login`: what it was given is no address it may try.
 */
export type WayBack =
  Said | 'no-login' | 'malformed-login' | 'not-named' | 'act-failed' | 'word-not-kept';

export interface WayBackOptions {
  readonly environment: Readonly<Record<string, string | undefined>>;
  /** Whether what takes the factor off at the sign-in service answers. */
  readonly helperAnswers: () => Promise<boolean>;
}

/** Carries out each of `requests`; answers how many this call did. */
async function carryOut(
  database: Database,
  requests: readonly RecoveryRequest[],
  key: OwnerResetKey,
): Promise<number> {
  let done = 0;
  for (const request of requests) {
    // oxlint-disable-next-line no-await-in-loop -- one request at a time
    if (await carryOutOwnerRecovery(database, request, key)) done += 1;
  }
  return done;
}

/** What waits for the named owner, carried out: the act of a pass without its words. */
export const recoverNamedOwner = async (
  store: WayBackStore,
  database: Database,
  key: OwnerResetKey,
): Promise<number> => await carryOut(database, await store.requests(), key);

/** One pass of the way back: what it could do, kept for the owner, then what was asked. Never throws. */
export async function wayBackPass(
  store: WayBackStore,
  database: Database,
  options: WayBackOptions,
): Promise<WayBack> {
  let named: Named | undefined;
  try {
    named = await store.named();
    if (named === undefined) return 'not-named';
    const held = ownerResetKeyFrom(options.environment);
    const said = held.ok ? await tried(database, named, held.key, options) : held.fault;
    // The word is for the owner to read. One that cannot be kept does not stop the act: it grows
    // old, and an old word is not ready.
    const kept = await store
      .say(named.loginId, said, held.ok ? held.key.keyId : null)
      .catch(() => false);
    // A helper that is silent now may answer later: the reset is recorded and its step stays owed.
    if (!held.ok || (said !== 'ready' && said !== 'helper-silent')) return said;
    if (!(await act(store, database, held.key))) return 'act-failed';
    return kept ? said : 'word-not-kept';
  } catch (error) {
    const fault = faultOf(error);
    if (named !== undefined) await store.say(named.loginId, fault, null).catch(() => false);
    return fault;
  }
}

/**
 * Carries out what waits; false when a try of it failed, and that alone is
 * noted as failed. A look for requests that fails is this pass's fault and gone
 * with the next good one, and a reset that is done stays done whatever becomes of the note.
 */
async function act(store: WayBackStore, database: Database, key: OwnerResetKey): Promise<boolean> {
  const requests = await store.requests();
  let done: number;
  try {
    done = await carryOut(database, requests, key);
  } catch (error) {
    await store.failed(faultOf(error)).catch(() => null);
    return false;
  }
  if (done > 0) await store.failed(null).catch(() => null);
  return true;
}

/** Tries what the act needs, on its own connection and by its own sealing; changes nothing. */
async function tried(
  database: Database,
  named: Named,
  key: OwnerResetKey,
  options: WayBackOptions,
): Promise<Said> {
  if (!isPlacedKey(key, named.keyId, named.mark)) return 'wrong-audit-key';
  const actorId = await ownerStands(database, named);
  if (actorId === undefined) return 'owner-changed';
  const { businessId, personId, loginId } = named;
  const made = { businessId, personId, loginId, actorId, factorId: '', requestId: '', resetId: '' };
  sealOwnerReset(key, made);
  return (await options.helperAnswers()) ? 'ready' : 'helper-silent';
}

/** Postgres's own errors by their name, the driver's by the start of their code. */
function faultOf(error: unknown): Fault {
  const { name, code } = (error ?? {}) as { readonly name?: unknown; readonly code?: unknown };
  const wire = /^(?:CONNECT|ECONN|EHOST|ENOTFOUND|ETIMEDOUT)/u.test(String(code));
  return name === 'PostgresError' || wire ? 'database' : 'other';
}
