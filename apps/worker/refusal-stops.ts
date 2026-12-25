// SPDX-License-Identifier: AGPL-3.0-only
//
// How the agent runner meets a refusal (#1624 R7, the run outcome contract):
// every code a turn, a read or a tool can be refused with is one named end
// code, and says who records it. A code the broker recorded is never sent
// again through `run.end`; a lease code stays `lease_lost`, never a tool
// refusal (design R5.2); authority already gone is `AUTHORITY_LOST`, which the
// stop that took it, or the sweep, records; the door's refusals while the
// delegation is live are the worker's to record. Any other code falls back to
// the surface's own (`TURN_MALFORMED`, `TOOL_REFUSED`), so the worker never
// reports an outcome the contract does not name.

import {
  isWorkerEndCode,
  outcomeOf,
  RUN_OUTCOMES,
  type EndCode,
} from '../../packages/core-wire/src/index.ts';

/** The attempt's stop: its code, and whether the server records it (else `run.end` does). */
export interface Stop {
  readonly refused: EndCode;
  readonly recorded: boolean;
}

/** Where the refusal came from: a turn (`model.call`), or a read or a tool. */
export type Surface = 'turn' | 'tool';

type Kind = 'door' | 'lease' | 'authority' | 'recorded' | 'own' | 'unknown';

/** The door's refusals while the delegation is live: no one else records them. */
const DOOR_CODES: ReadonlySet<string> = new Set([
  'SCOPE_NOT_GRANTED',
  'GATE_SHUT',
  'DELEGATION_EXCLUDES_OPERATION',
  'OPERATION_ID_REUSED',
]);

const LEASE_CODES: ReadonlySet<string> = new Set(['LEASE_EXPIRED', 'LEASE_NOT_OWNED']);

/** The work's authority is already gone: a `run.end` would be refused for the same reason. */
const AUTHORITY_GONE: ReadonlySet<string> = new Set([
  'DELEGATION_NOT_LIVE',
  'AUTH_SESSION_EXPIRED',
  'AUTH_NO_AGENT_IDENTITY',
]);

/** Whether a code from the wire is one of the contract's end codes: only those have a named outcome. */
const isEndCode = (code: string): code is EndCode =>
  RUN_OUTCOMES.includes(outcomeOf(code as EndCode));

function kindOf(code: string, surface: Surface): Kind {
  if (DOOR_CODES.has(code)) return 'door';
  if (LEASE_CODES.has(code)) return 'lease';
  if (AUTHORITY_GONE.has(code)) return 'authority';
  // A turn's other end codes are the broker's refusals, never sent through `run.end`. It records
  // them in its own transaction, except a `DECISION_STALE` or `AUTHORITY_LOST` met while it takes
  // its locks (`lockFacts`): that writes nothing, and `run.end` takes neither from a worker.
  if (surface === 'turn' && (code === 'ANSWER_ENDED' || isEndCode(code))) return 'recorded';
  if (surface === 'tool' && isWorkerEndCode(code)) return 'own';
  return 'unknown';
}

const FALLBACK: { readonly [S in Surface]: EndCode } = {
  turn: 'TURN_MALFORMED',
  tool: 'TOOL_REFUSED',
};

/** Keyed by every kind, so a new one fails the type check until it is met here. */
const MEET: { readonly [K in Kind]: (code: string, surface: Surface) => Stop } = {
  door: (code) => ({ refused: code as EndCode, recorded: false }),
  lease: (code) => ({ refused: code as EndCode, recorded: true }),
  authority: () => ({ refused: 'AUTHORITY_LOST', recorded: true }),
  // The reply to a call already ended is the lost answer, as the broker records it.
  recorded: (code) => ({
    refused: code === 'ANSWER_ENDED' ? 'ANSWER_LOST' : (code as EndCode),
    recorded: true,
  }),
  own: (code) => ({ refused: code as EndCode, recorded: false }),
  unknown: (_code, surface) => ({ refused: FALLBACK[surface], recorded: false }),
};

/** The stop a refusal on `surface` is. */
export const stopOfRefusal = (code: string, surface: Surface): Stop =>
  MEET[kindOf(code, surface)](code, surface);
