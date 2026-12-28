// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: A replay returns capabilities from after its audit wait and preserves its original receipt.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// oxlint-disable max-lines-per-function -- one coordinated database race and its receipt assertions
import { executeAgentCommand } from '../../packages/core-commands/src/commands/agent-envelope.ts';
import { isCommandRefusal } from '../../packages/core-commands/src/commands/refusal.ts';
import { connect } from '../../packages/core-records/src/tenancy/database.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { blockedBefore, hold, instantOf, waitPast } from '../support/lock-wait-race.ts';
import { agentWorld, type AgentWorld } from './agent-fixture.ts';

let world: AgentWorld;
beforeAll(async () => {
  if (databaseUrlFromEnvironment() === undefined) return;
  world = await agentWorld('replay_projection', `replay-${randomUUID()}`);
}, 120_000);
afterAll(async () => await world?.drop());

describe.skipIf(databaseUrlFromEnvironment() === undefined)(
  'capabilities replay after the audit wait',
  () => {
    it.each([true, false])(
      'returns current grants when write expiry during the wait is %s',
      async (expires) => {
        const person = await world.decider('capability reader');
        const picked = await world.pickUp(person, 'a task with changing authority');
        const request = { command: 'session.capabilities' as const, operationId: randomUUID() };
        const first = await world.asAgent(request, picked.credential);
        if (isCommandRefusal(first)) throw new Error(first.code);
        expect(first.detail['grants']).toContainEqual({ collection: 'task', action: 'write' });
        const expiry = await instantOf(
          world.db,
          `update public.grants set expires_at = clock_timestamp() + interval '3 seconds'
        where id = $1 returning expires_at::text as at`,
          [person.grants[expires ? 'write' : 'comment']],
        );
        const held = await hold(world.db, async (execute) => {
          await execute('select pg_advisory_xact_lock(hashtextextended($1::text, 0))', [
            world.business,
          ]);
        });
        const reader = connect(world.db.appUrl);
        const replay = executeAgentCommand(
          reader,
          world.business,
          { provider: 'supabase', subject: world.agentSubject() },
          picked.credential,
          request,
        );
        try {
          try {
            expect(await blockedBefore(world.db, held, expiry)).toBe(true);
            await waitPast(world.db, expiry);
          } finally {
            await held.letGo();
          }
          const answer = await replay;
          if (isCommandRefusal(answer)) throw new Error(answer.code);
          const grants = answer.detail['grants'];
          expect(grants).toContainEqual({ collection: 'task', action: 'read' });
          if (expires) expect(grants).not.toContainEqual({ collection: 'task', action: 'write' });
          else expect(grants).toContainEqual({ collection: 'task', action: 'write' });
          expect(await world.auditFor(request.operationId)).toEqual([
            { outcome: 'applied', code: null },
            { outcome: 'replayed', code: null },
          ]);
          const [stored] = await world.db.admin.execute<{ readonly result: unknown }>(
            'select result from public.operations where business_id = $1 and operation_id = $2',
            [world.business, request.operationId],
          );
          expect(stored?.result).toMatchObject({ detail: first.detail });
        } finally {
          await Promise.allSettled([replay]);
          await reader.close();
        }
      },
      30_000,
    );
  },
);
