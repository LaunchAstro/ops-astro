// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: Both command and direct database decisions reject revoked reviewer evidence, including a concurrent revocation, while settled or expired evidence remains usable.
/* oxlint-disable max-lines-per-function -- each authority transition keeps its decision proof and cleanup together */

import { randomUUID } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';
import { describe, expect, it } from 'vitest';
import {
  connect,
  revokeDelegation,
  settleDelegation,
} from '../../packages/core-records/src/index.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { codeOf } from '../commands/agent-fixture.ts';
import { agentVerdictWorld, type AgentVerdictWorld } from './agent-verdict-world.ts';

const serverUrl = databaseUrlFromEnvironment();
type Surface = 'command' | 'database';

async function decision(w: AgentVerdictWorld, surface: Surface): Promise<string> {
  if (surface === 'command') return codeOf(await w.decide(w.ava, w.first));
  try {
    await w.world.db.app.withBusiness(w.world.business, async (tx) => {
      await tx.query(
        `insert into public.review_decisions
          (business_id, id, review_id, revision_id, digest, response, author_person_id,
           decided_by_actor_id, decided_by_person_id, single_operator_self_approval)
         values ($1,$2,$3,$4,$5,'approve',$6,$7,$6,true)`,
        [
          w.world.business,
          randomUUID(),
          w.first.reviewId,
          w.first.revisionId,
          w.first.digest,
          w.ava.personId,
          w.ava.actorId,
        ],
      );
    });
    return 'not-a-refusal';
  } catch (error) {
    if (String(error).includes('no approving Astra review')) return 'ASTRA_REVIEW_MISSING';
    throw error;
  }
}

const cases = (['command', 'database'] as const).flatMap((surface) =>
  (['revoked', 'settled', 'expired'] as const).map((ending) => ({ surface, ending })),
);

describe.skipIf(serverUrl === undefined)('review evidence after its delegation ends', () => {
  it.each(cases)(
    '$surface decision distinguishes a $ending reviewer delegation',
    async ({ surface, ending }) => {
      const w = await agentVerdictWorld('reviewend');
      try {
        expect(codeOf(await w.record(w.first))).toBe('not-a-refusal');
        await w.world.db.app.withBusiness(w.world.business, async (tx) => {
          if (ending === 'revoked')
            expect(await revokeDelegation(tx, w.delegationId)).not.toBeNull();
          else if (ending === 'settled') await settleDelegation(tx, w.delegationId);
          else
            await tx.query(
              "update public.delegations set expires_at = clock_timestamp() + interval '0.1 seconds' where business_id = $1 and id = $2",
              [w.world.business, w.delegationId],
            );
        });
        if (ending === 'expired') await pause(150);
        expect(await decision(w, surface)).toBe(
          ending === 'revoked' ? 'ASTRA_REVIEW_MISSING' : 'not-a-refusal',
        );
        const rows = await w.world.db.admin.execute(
          'select id from public.review_decisions where business_id = $1',
          [w.world.business],
        );
        expect(rows).toHaveLength(ending === 'revoked' ? 0 : 1);
      } finally {
        await w.world.drop();
      }
    },
    120_000,
  );

  it.each(['command', 'database'] as const)(
    '%s waits for a concurrent revocation before judging the evidence',
    async (surface) => {
      const w = await agentVerdictWorld('reviewrevoke');
      const blocking = connect(w.world.db.appUrl);
      let unlock!: () => void;
      let ready!: (pid: number) => void;
      const held = new Promise<number>((resolve) => {
        ready = resolve;
      });
      const released = new Promise<void>((resolve) => {
        unlock = resolve;
      });
      let blocker: Promise<void> | undefined;
      let pending: Promise<string> | undefined;
      try {
        expect(codeOf(await w.record(w.first))).toBe('not-a-refusal');
        blocker = blocking.withBusiness(w.world.business, async (tx) => {
          expect(await revokeDelegation(tx, w.delegationId)).not.toBeNull();
          const [row] = await tx.query<{ pid: number }>('select pg_backend_pid() as pid');
          ready(Number(row?.pid));
          await released;
        });
        const pid = await held;
        pending = decision(w, surface);
        let waiting = false;
        for (let i = 0; i < 200 && !waiting; i++) {
          // oxlint-disable-next-line no-await-in-loop -- observe the actual separate-connection lock wait
          const [row] = await w.world.db.admin.execute<{ waiting: boolean }>(
            `select exists(select 1 from pg_stat_activity where datname = current_database()
            and $1::int = any(pg_blocking_pids(pid))) as waiting`,
            [pid],
          );
          waiting = row?.waiting === true;
          // oxlint-disable-next-line no-await-in-loop -- bounded poll for the delegation row lock
          if (!waiting) await pause(10);
        }
        expect(waiting).toBe(true);
        unlock();
        await blocker;
        expect(await pending).toBe('ASTRA_REVIEW_MISSING');
        expect(
          await w.world.db.admin.execute(
            'select id from public.review_decisions where business_id = $1',
            [w.world.business],
          ),
        ).toEqual([]);
      } finally {
        unlock();
        await blocker;
        await pending;
        await blocking.close();
        await w.world.drop();
      }
    },
    120_000,
  );
});
