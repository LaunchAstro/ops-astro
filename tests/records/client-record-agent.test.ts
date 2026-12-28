// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: Client facts by an agent (#2642, round register 38): inside a delegation minted for the client record the write lands as the agent's; a delegation for another client or a task, and a client with no agent edits on, are refused and change nothing.
/* eslint-disable max-lines-per-function -- one suite on one world, its cases in order */
//
// #2642, round register 38 (roadmap#980 question 8, Nathan's answer): an
// agent may change a client's facts inside its delegation. Inside it, the
// write lands as the agent's, with its old and new value kept; a delegation
// minted for another client, or for a task, is refused; a client with "no
// agent edits" on is refused whatever the delegation says, and so is a
// standing agent credential (API-2) with record:write ticked; and each refusal
// writes nothing. The first-client gate in front is
// `client-record-gate.test.ts`'s, on a world of its own. Every name is made up.

import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { enrol, grantTo } from '../commands/fixture.ts';
import { serverUrl } from '../acceptance/world.ts';
import {
  as,
  harness,
  member,
  outcome,
  tia,
  tiaToken,
  useClientsWorld,
} from '../authority/c32-clients-world.ts';
import {
  agentUpdate,
  changesOf,
  credentialUpdate,
  delegationFor,
  fieldOf,
  freshClient,
  recordOf,
  standingCredential,
  stored,
  update,
} from './client-record-world.ts';

useClientsWorld();

describe.skipIf(serverUrl === undefined)('a client record changed by an agent', () => {
  it('an agent inside its delegation for this client record changes its facts, as itself', async () => {
    const client = await freshClient('Delegated Clinic');
    const credential = await delegationFor(client.id, 'client_facts_inside');
    const saved = await agentUpdate(credential, client.id, client.revision, {
      website: 'delegated.example.com.au',
      lifecycle: 'Active',
    });
    expect(outcome(saved)).toEqual({ status: 200, code: 'ok' });
    const record = await recordOf(client.id);
    expect(fieldOf(record, 'website')?.value).toBe('https://delegated.example.com.au');
    const agent = harness.world.agent.actorId;
    expect((await changesOf(client.id)).map((change) => change['actor'])).toEqual([agent, agent]);
    // The tracked action names the agent.
    const events = await harness.world.db.admin.execute<{ outcome: string; actor: string }>(
      `select outcome, actor_id::text as actor from public.audit_events
        where business_id = $1 and command = 'record.update' and subject_record_id = $2`,
      [harness.world.alpha, client.id],
    );
    expect(events).toEqual([{ outcome: 'applied', actor: agent }]);
    expect(fieldOf(record, 'lifecycle')?.history?.[0]).toMatchObject({
      from: null,
      to: 'Active',
      byKind: 'agent',
    });
  });

  it('an agent outside its delegation (another client, or a task) is refused and nothing is written', async () => {
    const delegated = await freshClient('Their Clinic');
    const other = await freshClient('Not Their Clinic');
    const task = await harness.freshTask('a task the agent works on');
    const forClient = await delegationFor(delegated.id, 'client_facts_other');
    const forTask = await delegationFor(task.id, 'client_facts_task');
    const before = await stored();
    for (const [credential, why] of [
      [forClient, 'a delegation for another client'],
      [forTask, 'a delegation for a task'],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- each refusal measured alone
      const refused = await agentUpdate(credential, other.id, other.revision, { tier: 'Gold' });
      expect(outcome(refused), why).toEqual({ status: 403, code: 'DELEGATION_OUT_OF_PURPOSE' });
    }
    expect(await stored()).toEqual(before);
  });

  it('an agent on a client with "no agent edits" on is refused CLIENT_NO_AGENT_EDITS (403) and nothing is written', async () => {
    const client = await freshClient('Hands-off Clinic');
    const credential = await delegationFor(client.id, 'client_facts_hands_off');
    await harness.world.db.admin.execute(
      'update public.clients set no_agent_edits = true where id = $1',
      [client.id],
    );
    const before = await stored();
    const refused = await agentUpdate(credential, client.id, client.revision, { tier: 'Gold' });
    expect(outcome(refused)).toEqual({ status: 403, code: 'CLIENT_NO_AGENT_EDITS' });
    expect(await stored()).toEqual(before);
    // A person still changes it.
    const byPerson = await update(client.id, client.revision, { tier: 'Gold' });
    expect(outcome(byPerson)).toEqual({ status: 200, code: 'ok' });
  });

  it('a standing agent credential with record:write is refused CLIENT_NO_AGENT_EDITS on a hands-off client and writes nothing', async () => {
    const secret = await standingCredential();
    const open = await freshClient('Open Clinic');
    const saved = await credentialUpdate(secret, open.id, open.revision, { lifecycle: 'Active' });
    expect(outcome(saved), 'an ordinary client').toEqual({ status: 200, code: 'ok' });
    expect(fieldOf(await recordOf(open.id), 'lifecycle')?.history?.[0]).toMatchObject({
      byKind: 'agent',
    });
    const handsOff = await freshClient('Hands-off Standing Clinic');
    await harness.world.db.admin.execute(
      'update public.clients set no_agent_edits = true where id = $1',
      [handsOff.id],
    );
    const before = await stored();
    const refused = await credentialUpdate(secret, handsOff.id, handsOff.revision, {
      tier: 'Gold',
    });
    expect(outcome(refused)).toEqual({ status: 403, code: 'CLIENT_NO_AGENT_EDITS' });
    expect(await stored()).toEqual(before);
  });

  it("a delegated agent is refused an archived client, another business's client (NOT_FOUND) and a delegation whose person lost record:write, each writing nothing", async () => {
    const { world } = harness;
    // An archived client, under a delegation minted for its record.
    const archived = await freshClient('Archived Delegated Clinic');
    const forArchived = await delegationFor(archived.id, 'client_facts_archived');
    const closed = await as('/client/archive', {
      operationId: randomUUID(),
      clientId: archived.id,
    });
    expect(outcome(closed)).toEqual({ status: 200, code: 'ok' });
    // Another business's client: alpha's agent under a delegation naming it.
    const foreign = await freshClient('Foreign Delegated Clinic', world.bea.token, 'bravo');
    const forForeign = await delegationFor(foreign.id, 'client_facts_foreign');
    // A delegation whose person then loses record:write.
    const dee = await enrol(world.db.app, world.alpha, `dee-${randomUUID().slice(0, 8)}`);
    await world.db.app.withBusiness(world.alpha, async (tx) => {
      await grantTo(tx, member(dee), 'write', undefined, false, 'record');
    });
    const narrowed = await freshClient('Narrowed Delegated Clinic');
    const forNarrowed = await delegationFor(narrowed.id, 'client_facts_narrowed', dee);
    await world.db.admin.execute(
      `update public.grants set revoked_at = greatest(now(), granted_at)
        where business_id = $1 and subject_id = any($2::uuid[]) and collection = 'record'
          and action = 'write' and revoked_at is null`,
      [world.alpha, [dee.personId, dee.actorId]],
    );
    const before = await stored();
    for (const [credential, client, code, status] of [
      [forArchived, archived, 'CLIENT_ARCHIVED', 409],
      // Minted naming bravo's id exactly, so the purpose matches; in alpha that id names
      // no client record, the same NOT_FOUND a made-up id gets (T1-N5).
      [forForeign, foreign, 'NOT_FOUND', 404],
      [forNarrowed, narrowed, 'DELEGATION_NARROWED', 403],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- each refusal measured alone
      const refused = await agentUpdate(credential, client.id, client.revision, { tier: 'Gold' });
      expect(outcome(refused), code).toEqual({ status, code });
    }
    expect(await stored()).toEqual(before);
  });

  it("a standing credential is refused an archived client and another business's client (NOT_FOUND), and none is issued wider than its issuer's grant", async () => {
    const { world } = harness;
    const secret = await standingCredential();
    const archived = await freshClient('Archived Standing Clinic');
    const closed = await as('/client/archive', {
      operationId: randomUUID(),
      clientId: archived.id,
    });
    expect(outcome(closed)).toEqual({ status: 200, code: 'ok' });
    const foreign = await freshClient('Foreign Standing Clinic', world.bea.token, 'bravo');
    const before = await stored();
    const onArchived = await credentialUpdate(secret, archived.id, archived.revision, {
      tier: 'Gold',
    });
    expect(outcome(onArchived)).toEqual({ status: 409, code: 'CLIENT_ARCHIVED' });
    const onForeign = await credentialUpdate(secret, foreign.id, foreign.revision, {
      tier: 'Gold',
    });
    expect(outcome(onForeign)).toEqual({ status: 404, code: 'NOT_FOUND' });
    expect(await stored()).toEqual(before);
    // Outside the grants: a credential carries business-wide reach only, so a
    // person holding record:write at one client cannot issue one with it.
    const one = await freshClient('One Client Issuer Clinic');
    await world.db.app.withBusiness(world.alpha, async (tx) => {
      await grantTo(tx, member(tia), 'write', undefined, false, 'credential');
      await grantTo(tx, member(tia), 'write', { kind: 'party', id: one.id }, false, 'record');
    });
    const wider = await as(
      '/credential/issue',
      {
        operationId: `crm-2642-${randomUUID()}`,
        scope: [{ collection: 'record', action: 'write' }],
        expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
        purpose: `one client only ${randomUUID()}`,
      },
      tiaToken,
    );
    expect(outcome(wider)).toEqual({ status: 403, code: 'CREDENTIAL_SCOPE_WIDENS' });
  });
});
