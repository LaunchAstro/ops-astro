// SPDX-License-Identifier: AGPL-3.0-only
//
// The site runner's claims through the queue (`docs/local/SITE-RUNNER.md`, "The lease"): the
// `site_publish` work a person approved, picked up as the runner's agent
// actor, renewed while followed, and handed back once settled. Each pickup's
// credential is kept in memory for its lease and never written anywhere: a
// restarted runner leaves its old lease to lapse, and the sweep puts the work
// back on the queue. A hand-back the API never answered is kept with its
// credential and operation id and sent again on a later pass (#3782). Finding
// the task's correction grants nothing: every read under the lease is checked
// again by `readCorrectionForRun`.

import { randomUUID } from 'node:crypto';
import type { BusinessId, Database } from '../../packages/core-records/src/index.ts';
import type { Beat, Claim, Claims } from './runner.ts';

/** An agent call's settled answer: a success's detail, a refusal's code, or no usable answer. */
export type Answer =
  | { readonly detail: Readonly<Record<string, unknown>> }
  | { readonly refused: string }
  | { readonly fault: true };

/** One agent call, under the pickup's credential when it acts on a lease. */
export type AgentCall = (
  verb: string,
  body: Readonly<Record<string, unknown>>,
  pickup?: string,
) => Promise<Answer>;

/** The purpose a person's Launch gives the step that puts a correction's task on the queue. */
export const SITE_PURPOSE = 'site_publish';

/** The task's oldest correction the runner can run under its lease, or nothing. */
async function correctionOn(
  db: Database,
  business: BusinessId,
  taskId: string,
): Promise<string | undefined> {
  return await db.withBusiness(business, async (tx) => {
    const [row] = await tx.query<{ readonly id: string }>(
      `select id from public.live_corrections
        where business_id = $1 and task_id = $2 and state in ('approved', 'accepted', 'unknown')
        order by created_at, id limit 1`,
      [tx.businessId, taskId],
    );
    return row?.id;
  });
}

/** What a refusal's code may be when printed: the server's text it came with never is. */
const CODE = /^[A-Z][A-Z0-9_]{0,63}$/u;

/** A refusal's code as it may be printed or reported: `unreadable` when it does not read as one. */
export const printable = (refused: string): string => (CODE.test(refused) ? refused : 'unreadable');

/**
 * A `task.queue` the runner could not read: refused, with its code, or with no
 * usable answer. The pass fails on it, never reading the queue as empty.
 */
export class QueueUnread extends Error {
  /** The refusal's code when it reads as one, `unreadable` when not; none for a fault. */
  readonly code: string | undefined;

  constructor(refused?: string) {
    const code = refused === undefined ? refused : printable(refused);
    super(
      code === undefined ? 'the queue gave no usable answer' : `the queue was refused: ${code}`,
    );
    this.name = code === undefined ? 'QueueFault' : 'QueueRefused';
    this.code = code;
  }
}

/** The queue's work; a refused queue, or one with no list of work, fails the pass. */
function entriesOf(answer: Answer): readonly Readonly<Record<string, unknown>>[] {
  if ('refused' in answer) throw new QueueUnread(answer.refused);
  const queue = 'detail' in answer ? answer.detail['queue'] : undefined;
  if (!Array.isArray(queue)) throw new QueueUnread();
  return queue as readonly Readonly<Record<string, unknown>>[];
}

/** The queue's work as the agent reads it; one it could not read throws `QueueUnread`. */
export async function queueOf(
  call: AgentCall,
): Promise<readonly Readonly<Record<string, unknown>>[]> {
  // A call that never answered is a queue with no usable answer too.
  return entriesOf(await call('task.queue', {}).catch(() => ({ fault: true }) as const));
}

type Lease = Omit<Claim, 'correctionId' | 'taskId'>;

/** The refusals that say the lease, or the right to work under it, is gone. */
const LEASE_GONE: ReadonlySet<string> = new Set([
  'LEASE_NOT_OWNED',
  'LEASE_EXPIRED',
  'SCOPE_NOT_GRANTED',
  'DELEGATION_NOT_LIVE',
  'DELEGATION_EXPIRED',
  'DELEGATION_REVOKED',
  'DELEGATION_NARROWED',
]);

/** A call whose transport threw gave no usable answer either. */
const answered = async (asked: Promise<Answer>): Promise<Answer> =>
  await asked.catch(() => ({ fault: true }) as const);

/** A hand-back not answered yet: the same bytes, operation id and credential each time it is sent. */
interface Owed {
  readonly body: Readonly<Record<string, unknown>>;
  readonly pickup: string;
}

/** The leases this process holds a credential for, and the hand-backs it still owes, by lease. */
interface Leases {
  readonly pickups: Map<string, string>;
  readonly owed: Map<string, Owed>;
}

/** One hand-back sent; owed no longer once the API has answered it, a quota's "later" aside. */
async function send(call: AgentCall, { owed }: Leases, leaseId: string, one: Owed): Promise<void> {
  const answer = await answered(call('task.handback', one.body, one.pickup));
  const later =
    'fault' in answer || ('refused' in answer && answer.refused === 'AGENT_QUOTA_EXCEEDED');
  if (!later) owed.delete(leaseId);
}

/** The lease handed back with its pickup's credential: completed once live, else failed. */
async function handBack(
  call: AgentCall,
  leases: Leases,
  lease: Lease,
  outcome: string,
): Promise<void> {
  const { leaseId, fence } = lease;
  const pickup = leases.pickups.get(leaseId);
  leases.pickups.delete(leaseId);
  // A lost lease has nothing left to hand back.
  if (pickup === undefined || outcome === 'LEASE_LOST') return;
  const done = outcome === 'live' ? 'completed' : 'failed';
  const report = { correction: outcome };
  const body = { operationId: randomUUID(), leaseId, fence, outcome: done, report };
  const one = { body, pickup };
  leases.owed.set(leaseId, one);
  await send(call, leases, leaseId, one);
}

/** The claims, and a person task raised on a claim's task: an internal comment under its lease. */
export interface QueueClaims extends Claims {
  readonly raise: (claim: Claim, reason: string) => Promise<void>;
  /** The lease holder the API named in its last pickup answer: the runner's own actor. */
  readonly holder: () => string;
}

/** The claims `pick` takes of the queued site work; a throw ends the taking, and loses none taken. */
async function takeEach(
  queued: readonly Readonly<Record<string, unknown>>[],
  pick: (entry: Readonly<Record<string, unknown>>) => Promise<Claim | undefined>,
): Promise<readonly Claim[]> {
  const claims: Claim[] = [];
  for (const entry of queued.filter((work) => work['purpose'] === SITE_PURPOSE)) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- one pickup at a time, each its own lease
      const claim = await pick(entry);
      if (claim !== undefined) claims.push(claim);
    } catch (fault) {
      // The claims already taken are leases held: they run, and the next pass asks again.
      if (claims.length === 0) throw fault;
      break;
    }
  }
  return claims;
}

export function queueClaims(call: AgentCall, db: Database, business: BusinessId): QueueClaims {
  const leases: Leases = { pickups: new Map(), owed: new Map() };
  const { pickups } = leases;
  let holder = '';
  // A pickup whose answer is lost holds a lease nobody renews: it lapses and the sweep returns it.
  const pick = async (entry: Readonly<Record<string, unknown>>): Promise<Claim | undefined> => {
    const picked = await call('task.pickup', { reservationId: entry['reservationId'] });
    if (!('detail' in picked)) return undefined;
    const lease = {
      leaseId: String(picked.detail['leaseId']),
      fence: Number(picked.detail['fence']),
    };
    pickups.set(lease.leaseId, String(picked.detail['credential']));
    holder = String(picked.detail['holderActorId'] ?? '');
    const taskId = String(entry['taskId']);
    const correctionId = await correctionOn(db, business, taskId);
    if (correctionId !== undefined) return { correctionId, taskId, ...lease };
    await handBack(call, leases, lease, 'NO_RUNNABLE_CORRECTION');
    return undefined;
  };
  return {
    holder: () => holder,
    async take() {
      for (const [leaseId, one] of leases.owed) {
        // oxlint-disable-next-line no-await-in-loop -- one hand-back at a time
        await send(call, leases, leaseId, one);
      }
      return await takeEach(await queueOf(call), pick);
    },
    async beat({ leaseId, fence }): Promise<Beat> {
      const pickup = pickups.get(leaseId);
      if (pickup === undefined) return 'lost';
      const answer = await answered(call('task.heartbeat', { leaseId, fence }, pickup));
      if ('detail' in answer) return 'held';
      return 'refused' in answer && LEASE_GONE.has(answer.refused) ? 'lost' : 'unknown';
    },
    release: async (claim, outcome) => await handBack(call, leases, claim, outcome),
    async raise({ leaseId, taskId }, reason) {
      const body = { recordId: taskId, body: `Site runner: ${reason}`, audience: 'internal' };
      await call('task.comment', body, pickups.get(leaseId));
    },
  };
}
