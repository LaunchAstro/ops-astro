// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: Own run, Docs and replay custody. Pauses at committed reservation, subscription admission and M5 carriage to change authority or page size before rebinding.
import { beforeEach, expect, it } from 'vitest';
import {
  reserveModelCall,
  sendReservedCall,
  type Broker,
} from '../../packages/core-custody/src/index.ts';
import { taskAdmission } from '../../packages/core-custody/src/broker-admission.ts';
import { lockFacts } from '../../packages/core-custody/src/broker-facts.ts';
import { judgeCarriedTask } from '../../packages/core-custody/src/broker-carried-task.ts';
import { AGENT_TOOLS } from '../../packages/core-wire/src/index.ts';
import {
  caller,
  noDatabase,
  requestFor,
  s,
  stepOf,
  useBrokerWorld,
  world,
} from './broker-world.ts';
import { docsBroker, grantDocs, readyRead } from './docs-turn-world.ts';

useBrokerWorld('docs_rebind');
beforeEach(async () => {
  if (!noDatabase) await grantDocs();
});
const live = it.skipIf(noDatabase);
async function reserved() {
  const { work, seeded, parts } = await readyRead();
  await stepOf(work);
  const request = requestFor(work, {
    operation: 'model.replay_turn',
    fields: [],
    turn: { turnOrdinal: 1, tools: AGENT_TOOLS, parts },
  });
  const on = docsBroker() as Broker;
  const held = await s.db.app.withBusiness(
    s.business,
    async (tx) => await reserveModelCall(tx, caller(work), request, on),
  );
  if (!held.ok) throw new Error(`reserve refused ${held.code}`);
  return { work, seeded, request, on, held: held.reserved };
}
const removeDocs = async (): Promise<void> => {
  await s.db.admin.execute(
    "update public.grants set revoked_at = clock_timestamp() where business_id = $1 and collection = 'docs' and action = 'read' and revoked_at is null",
    [s.business],
  );
};
live('checks the Docs grant again between reservation and start', async () => {
  const { work, request, on, held } = await reserved();
  await removeDocs();
  const before = world.provider.seen.length;
  const result = await sendReservedCall(s.db.app, s.business, caller(work), request, held, on);
  expect(result).toMatchObject({ ok: false, code: 'PROVENANCE_UNBOUND' });
  expect(world.provider.seen).toHaveLength(before);
});
live('checks a freshly grown page against the provider limit before dispatch', async () => {
  const { work, seeded, request, on, held } = await reserved();
  await s.db.admin.execute(
    "update public.docs_pages set body = repeat('x', 10000) where business_id = $1 and id = $2",
    [s.business, seeded.pageId],
  );
  const adapter = on.providers.get('replay');
  if (adapter === undefined) throw new Error('replay adapter absent');
  const bounded: Broker = {
    ...on,
    providers: new Map([['replay', { ...adapter, bodyLimit: 5000 }]]),
  };
  const before = world.provider.seen.length;
  const result = await sendReservedCall(s.db.app, s.business, caller(work), request, held, bounded);
  expect(result).toMatchObject({ ok: false, code: 'CALL_RELEASED' });
  expect(result).toMatchObject({ reason: 'PROMPT_TOO_LARGE' });
  expect(world.provider.seen).toHaveLength(before);
});
live(
  'subscription admission derives the lease identity and refuses a lost Docs grant',
  async () => {
    const { request, held } = await reserved();
    await s.db.admin.execute("update public.model_calls set state = 'dispatched' where id = $1", [
      held.callId,
    ]);
    const admit = taskAdmission(s.db.app, s.business, request, held);
    const first = await admit();
    expect(first).toBeDefined();
    first?.end();
    // End the held admission transaction before revoking its grant.
    await removeDocs();
    expect(await admit()).toBeUndefined();
  },
);
live(
  'M5 carriage rebinding refuses lost Docs authority even when earlier call facts stand',
  async () => {
    const { work, request, on, held } = await reserved();
    const facts = await s.db.app.withBusiness(
      s.business,
      async (tx) => await lockFacts(tx, caller(work), request),
    );
    if (!facts.ok) throw new Error('facts lost');
    const carrier = { agent: s.agentActorId, people: [s.decider.personId] };
    const carried = { callId: held.callId, caller: caller(work), request, broker: on, carrier };
    const judgement = async () =>
      await s.db.app.withBusiness(s.business, async (tx) => {
        const [clock] = await tx.query<{ at: string }>('select clock_timestamp()::text as at');
        return await judgeCarriedTask(
          tx,
          carried,
          { facts: facts.facts, route: held.route, operation: held.operation },
          String(clock?.at),
        );
      });
    expect(await judgement()).toEqual({ ok: true });
    await removeDocs();
    expect(await judgement()).toEqual({ ok: false, code: 'PROVENANCE_UNBOUND' });
  },
);
