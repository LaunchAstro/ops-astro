// SPDX-License-Identifier: AGPL-3.0-only
//
// A delegation's refusals, and the rule on the keys it may carry: moved
// unchanged out of `delegations.ts`, which re-exports the types. The run
// ceiling (MP-6-2), the key shape, and `refusedAsAsked`, which every mint asks
// before any row or grant is read (#2649). No database here.

import { refuseCommand, type CommandRefusal } from '../register.ts';
import { agentMayHold } from './agent-credentials.ts';
import type { Action } from './grants.ts';

export type DelegationRefusalCode =
  | 'DELEGATION_EXCLUDES_DECISION'
  | 'DELEGATION_OUT_OF_PURPOSE'
  | 'DELEGATION_NARROWED'
  | 'DELEGATION_NOT_LIVE'
  | 'DELEGATION_WIDENS'
  | 'DELEGATION_ALREADY_LIVE'
  | 'DELEGATION_EXPIRED'
  | 'DELEGATION_REVOKED';

/** The same shape `grants.ts` returns, with this module's codes. Returned, never thrown. */
export type DelegationDecision<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly refusal: CommandRefusal<DelegationRefusalCode> };

/** The actions a delegation may carry. `decide` is not one of them (I07). */
export type DelegableAction = Exclude<Action, 'decide'>;

/**
 * The actions a collection carries in a delegation, where that is fewer than
 * every action. A delegation's reach is its collections times its actions, so
 * `run` is held to `write` (MP-6-2's `state revised`, ORCH34): an agent whose
 * person holds `run:write` may revise its run's state, and reaches nothing
 * else on `run`, since no other `run` key exists. Docs carries read and
 * write; the pickup’s comment action remains on its existing collections.
 */
const CEILING: Readonly<Record<string, readonly DelegableAction[]>> = {
  run: ['write'],
  docs: ['read', 'write'],
};

/** A collection's own ceiling: never one it inherits, as `constructor` would from Object. */
const ceilingOf = (collection: string): readonly DelegableAction[] | undefined =>
  Object.hasOwn(CEILING, collection) ? CEILING[collection] : undefined;

export const withinCeiling = (collection: string, action: string): boolean =>
  ceilingOf(collection)?.includes(action as DelegableAction) ?? true;

export const ceilingWords = (collection: string): string =>
  `${collection} carries ${(ceilingOf(collection) ?? []).join(' and ')} only`;

/** A collection or an action as a key spells it: no `:` to move the split `agentMayHold` reads. */
const KEY_PART = /^[a-z][a-z0-9_]*$/u;

const keyShaped = (collection: string, action: string): boolean =>
  KEY_PART.test(collection) && KEY_PART.test(action);

/**
 * Whether an agent may hold `collection:action`: each part key-shaped, then
 * `agentMayHold`. Every pair is asked, the `run` ceiling's too: a pair the
 * ceiling would answer nothing on is still never written into a delegation.
 */
export const agentMay = (collection: string, action: string): boolean =>
  keyShaped(collection, action) && agentMayHold(`${collection}:${action}`);

/** The first pair of these that `may` refuses, as `collection:action`. */
function firstPairNot(
  collections: readonly string[],
  actions: readonly string[],
  may: (collection: string, action: string) => boolean,
): string | undefined {
  for (const collection of collections) {
    const action = actions.find((one) => !may(collection, one));
    if (action !== undefined) return `${collection}:${action}`;
  }
  return undefined;
}

export const NO_AGENT_KEY_FIX: string =
  'An agent never holds decide, share or manage, a money key, or a key the catalogue gives no ' +
  'agent: a person does that work, or narrow the purpose.';

/**
 * What a mint refuses from its own request, before any row or grant is read,
 * for a mint, a helper child and a pickup child alike (#2649). `decide` is
 * refused first, on its own ground (I07), so it is never reported as a key.
 * Then a pair that is not key-shaped, before anything looks a collection up;
 * then a collection its ceiling leaves none of the asked actions on, in the
 * ceiling's words, naming a pair no agent holds in any asked collection where
 * there is one; then any other pair no agent may hold. Each refusal is
 * `DELEGATION_WIDENS`.
 */
export function refusedAsAsked(
  collections: readonly string[],
  actions: readonly string[],
): DelegationDecision<never> | undefined {
  if (actions.includes('decide')) return decideRefused();
  const misshapen = firstPairNot(collections, actions, keyShaped);
  if (misshapen !== undefined) {
    return refuse('DELEGATION_WIDENS', `no agent holds ${misshapen}`, NO_AGENT_KEY_FIX);
  }
  const bare = collections.find((collection) =>
    actions.every((action) => !withinCeiling(collection, action)),
  );
  if (bare !== undefined) {
    const also = firstPairNot(collections, actions, agentMay);
    return also === undefined
      ? refuse(
          'DELEGATION_WIDENS',
          `${ceilingWords(bare)}, and the purpose asks for none of it`,
          'narrow the purpose, or grant the person that authority first',
        )
      : refuse(
          'DELEGATION_WIDENS',
          `no agent holds ${also}, and ${ceilingWords(bare)}`,
          NO_AGENT_KEY_FIX,
        );
  }
  const forbidden = firstPairNot(collections, actions, agentMay);
  return forbidden === undefined
    ? undefined
    : refuse('DELEGATION_WIDENS', `no agent holds ${forbidden}`, NO_AGENT_KEY_FIX);
}

export const DECISION_FIX = 'A person decides. Propose the change and let one of them decide it.';

export function refuse(
  code: DelegationRefusalCode,
  reason: string,
  fix: string,
): DelegationDecision<never> {
  return { ok: false, refusal: refuseCommand(code, [], [reason, fix]) };
}

export const decideRefused = (): DelegationDecision<never> =>
  refuse('DELEGATION_EXCLUDES_DECISION', 'a delegation never carries decide', DECISION_FIX);
