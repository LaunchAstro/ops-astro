// SPDX-License-Identifier: AGPL-3.0-only
//
// What the decision path's suite calls it with (20261223062700_gate_decision_path,
// #681): the arguments `decide` would sign for a pending gate, one call as the
// application role that always rolls back, and the insert the application role
// may no longer make. Not a suite.

import { randomUUID } from 'node:crypto';
import {
  CHAIN_GENESIS,
  LINK_VERSION,
  chainHash,
  decidedAtText,
  decisionLink,
  decisionPayload,
  digestOf,
  sign,
  type DecisionPayloadFields,
} from '../../packages/core-runtime/src/signing.ts';
import type { Member } from '../commands/fixture.ts';
import { createTask, freshPurpose, propose, type Schedules } from '../runtime/schedules-harness.ts';

const KEY = { id: 'test/decision-path@1', secret: 'synthetic' };
export const RECORD = `select public.record_gate_decision($1::text::jsonb, $2, $3, $4) as id`;
/** The insert `decide` made before the path. */
export const DIRECT = `insert into public.gate_decisions
  (business_id, id, gate_id, version_id, lineage_id, seq, decision, round,
   decided_by_person_id, decided_by_actor_id, payload, payload_digest,
   evidence_digest, signing_key_id, signature, prev_hash, hash)
  select $1, p.id, p.gate, p.version, p.lineage, p.seq, p.decision, p.round, p."by", p.actor,
         $2::text::jsonb, $3, p.evidence, p.key, $4, p.prev, $5
    from jsonb_to_record($2::text::jsonb) as p (id uuid, gate uuid, version uuid, lineage uuid,
         seq bigint, decision text, round int, "by" uuid, actor uuid, evidence text, key text,
         prev text)`;

export type Execute = <Row>(
  text: string,
  parameters?: readonly unknown[],
) => Promise<readonly Row[]>;
export type Change = Partial<Record<keyof DecisionPayloadFields | 'link', unknown>>;

export type Decider = Pick<Member, 'personId' | 'actorId'>;

export interface Gate {
  readonly gateId: string;
  readonly taskId: string;
}

/** The four arguments `decide` would pass for this gate and decider, with `change` signed in. */
export async function signed(
  run: Execute,
  business: string,
  gateId: string,
  by: Decider,
  change: Change = {},
): Promise<string[]> {
  const [gate] = await run<{
    version: string;
    lineage: string;
    round: number;
    evidence: string;
    at: string;
  }>(
    `select g.version_id as version, g.lineage_id as lineage, g.round, p.rendered_digest as evidence,
            ${decidedAtText('now()')} as at
       from public.gates g join public.evidence_packs p on p.id = g.evidence_pack_id
      where g.id = $1`,
    [gateId],
  );
  if (gate === undefined) throw new Error('no such gate');
  const [head] = await run<{ seq: string; hash: string }>(
    `select seq::text as seq, hash from public.gate_decisions where business_id = $1
      order by gate_decisions.seq desc limit 1`,
    [business],
  );
  const fields = {
    id: randomUUID(),
    seq: Number(head?.seq ?? 0) + 1,
    prev: head?.hash ?? CHAIN_GENESIS,
    gate: gateId,
    version: gate.version,
    lineage: gate.lineage,
    round: gate.round,
    decision: 'approve',
    by: by.personId,
    actor: by.actorId,
    decidedAt: gate.at,
    note: 'synthetic',
    evidence: gate.evidence,
    key: KEY.id,
    ...change,
  } as DecisionPayloadFields;
  const payload = { ...decisionPayload(fields), ...change };
  const payloadDigest = digestOf(payload);
  const signature = sign(KEY, payloadDigest);
  const link = { ...fields, person: fields.by, payloadDigest, signature };
  const hash = chainHash(fields.prev, decisionLink(LINK_VERSION, link));
  return [JSON.stringify(payload), payloadDigest, signature, hash];
}

/** A proposal nobody has decided, on a new task. */
export async function pendingGate(on: Schedules): Promise<Gate> {
  const taskId = await createTask(on, `decision path ${randomUUID()}`);
  const proposal = await propose(on, taskId, { purpose: freshPurpose() });
  return { gateId: String(proposal['gateId']), taskId };
}

/**
 * One call of the path as the application role, rolled back. The owner first
 * makes `before` true inside the same transaction. Answers `accepted`, or the
 * refusal's code and words.
 */
export async function recordOnce(
  s: Schedules,
  gate: Gate,
  by: Decider,
  how: { change?: Change; before?: string; business?: string; isolation?: string } = {},
): Promise<string> {
  const rollback = new Error('accepted, rolled back');
  const business = how.business ?? s.business;
  try {
    await s.db.admin.transaction(async (execute) => {
      if (how.isolation !== undefined)
        await execute(`set transaction isolation level ${how.isolation}`);
      if (how.before !== undefined) {
        const changed = await execute(`${how.before} returning 1 as changed`, [gate.gateId]);
        if (changed.length !== 1) throw new Error('the planted change met no row');
      }
      const parameters = await signed(execute as Execute, business, gate.gateId, by, how.change);
      await execute('set local role ops_astro_app');
      await execute(`select set_config('app.business_id', $1, true)`, [business]);
      const rows = await execute<{ id: string }>(RECORD, parameters);
      const { id } = JSON.parse(String(parameters[0])) as { id: string };
      if (rows[0]?.id !== id) throw new Error('the path answered another decision');
      throw rollback;
    });
  } catch (error) {
    if (error === rollback) return 'accepted';
    const code = (error as { code?: unknown }).code;
    if (code === undefined) throw error;
    return `${String(code)} ${String(error)}`;
  }
  throw new Error('the transaction neither threw nor rolled back');
}
