// SPDX-License-Identifier: AGPL-3.0-only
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

import { describe, expect, it } from 'vitest';
import { serverUrl } from '../acceptance/world.ts';
import { harness, outcome, useClientsWorld } from '../authority/c32-clients-world.ts';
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
});
