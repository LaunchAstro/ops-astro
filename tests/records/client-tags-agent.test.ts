// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: An agent keeps a client's tags inside its delegation for that client (add new, add existing, remove, as itself), or with a standing record:write credential; out of purpose refused; no agent edits refuses every tag write and makes no tag; another business's tag refused; each refusal writes nothing.
/* eslint-disable max-lines-per-function -- one suite on one world, its cases in order */
//
// An agent keeps a client's tags as it keeps its services and contacts: a
// delegation minted for that client's record selects an existing tag by name
// or id and removes one, as the agent; so does a standing
// credential with `record:write` ticked. A delegation minted for another
// client, or for a task, is refused. A client with "no agent edits" on
// refuses every tag write, by delegation or standing credential, and no tag
// is made on the way. Each refusal writes nothing. The first-client gate in
// front is `client-contacts-gate.test.ts`'s. Every name is made up.

import { describe, expect, it } from 'vitest';
import { serverUrl } from '../acceptance/world.ts';
import { harness, outcome, useClientsWorld } from '../authority/c32-clients-world.ts';
import { delegationFor, freshClient, standingCredential } from './client-record-world.ts';
import { actionsOf, sendAsAgent, sendWithCredential } from './client-contacts-commands-world.ts';
import {
  NO_TAG,
  TAG,
  addTag,
  stored,
  tagIdOf,
  tagRecordCount,
  tagsOf,
  unique,
} from './client-tags-world.ts';

useClientsWorld();

const OK = { status: 200, code: 'ok' };
const OUT_OF_PURPOSE = { status: 403, code: 'DELEGATION_OUT_OF_PURPOSE' };
const NO_AGENT_EDITS = { status: 403, code: 'CLIENT_NO_AGENT_EDITS' };

describe.skipIf(serverUrl === undefined)("a client's tags kept by an agent", () => {
  it('an agent inside its delegation for the client record picks an existing tag by name, adds another and removes one, as itself', async () => {
    const client = await freshClient('Delegated Tags');
    const other = await freshClient('Delegated Tags Elsewhere');
    const existing = await addTag(other.id, unique('Dental'));
    const credential = await delegationFor(client.id, 'tags_inside');
    const fresh = unique('Agent Nonprofit');
    await addTag(other.id, fresh);
    const made = await sendAsAgent(credential, TAG.add(client.id, fresh));
    expect(outcome(made)).toEqual(OK);
    const freshId = tagIdOf(made);
    expect(outcome(await sendAsAgent(credential, TAG.link(client.id, existing)))).toEqual(OK);
    expect((await tagsOf(client.id)).map((row) => row.tag).toSorted()).toEqual(
      [freshId, existing].toSorted(),
    );
    expect(outcome(await sendAsAgent(credential, TAG.unlink(client.id, freshId)))).toEqual(OK);
    expect((await tagsOf(client.id)).map((row) => row.tag)).toEqual([existing]);
    const agent = { outcome: 'applied', actor: harness.world.agent.actorId };
    expect(await actionsOf('record.create', client.id)).toEqual([agent]);
    expect(await actionsOf('record.link', client.id)).toEqual([agent]);
    expect(await actionsOf('record.unlink', client.id)).toEqual([agent]);
  });

  it('an agent outside its delegation (another client, or a task) is refused and nothing is written', async () => {
    const delegated = await freshClient('Their Tags');
    const other = await freshClient('Not Their Tags');
    const tagId = await addTag(other.id, unique('Other Retail'));
    const task = await harness.freshTask('a task the agent works on');
    const forClient = await delegationFor(delegated.id, 'tags_other');
    const forTask = await delegationFor(task.id, 'tags_task');
    const before = await stored();
    for (const credential of [forClient, forTask]) {
      for (const command of [
        TAG.add(other.id, unique('Sneaked In')),
        TAG.link(other.id, tagId),
        TAG.unlink(other.id, tagId),
      ]) {
        // oxlint-disable-next-line no-await-in-loop -- each refusal measured alone
        expect(outcome(await sendAsAgent(credential, command)), command[0]).toEqual(OUT_OF_PURPOSE);
      }
    }
    expect(await stored()).toEqual(before);
  });

  it('a client with "no agent edits" on refuses every tag write, by delegation or standing credential, and makes no tag', async () => {
    const client = await freshClient('Hands-off Tags');
    const kept = await addTag(client.id, unique('Hands-off Kept'));
    const spare = await addTag((await freshClient('Hands-off Spare')).id, unique('Spare'));
    const credential = await delegationFor(client.id, 'tags_hands_off');
    const secret = await standingCredential();
    await harness.world.db.admin.execute(
      'update public.clients set no_agent_edits = true where id = $1',
      [client.id],
    );
    const fresh = unique('Never Made');
    const before = await stored();
    for (const command of [
      TAG.add(client.id, fresh),
      TAG.link(client.id, spare),
      TAG.unlink(client.id, kept),
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- each refusal measured alone
      const delegated = await sendAsAgent(credential, command);
      expect(outcome(delegated), `${command[0]} delegated`).toEqual(NO_AGENT_EDITS);
      // oxlint-disable-next-line no-await-in-loop -- each refusal measured alone
      const standing = await sendWithCredential(secret, command);
      expect(outcome(standing), `${command[0]} standing`).toEqual(NO_AGENT_EDITS);
    }
    expect(await stored()).toEqual(before);
    expect(await tagRecordCount(fresh)).toBe(0);
    expect((await tagsOf(client.id)).map((row) => row.tag)).toEqual([kept]);
  });

  it("a standing credential with record:write keeps an ordinary client's tags, and is refused another business's tag", async () => {
    const { world } = harness;
    const open = await freshClient('Standing Open Tags');
    const secret = await standingCredential();
    const name = unique('Standing Trades');
    await addTag((await freshClient('Standing Source')).id, name);
    const made = await sendWithCredential(secret, TAG.add(open.id, name));
    expect(outcome(made)).toEqual(OK);
    const tagId = tagIdOf(made);
    expect(outcome(await sendWithCredential(secret, TAG.unlink(open.id, tagId)))).toEqual(OK);
    expect(outcome(await sendWithCredential(secret, TAG.link(open.id, tagId)))).toEqual(OK);
    const [actor] = await actionsOf('record.create', open.id);
    expect(actor?.['actor']).not.toBe(world.ada.actorId);
    const bravoClient = await freshClient('Standing Bravo Tags', world.bea.token, 'bravo');
    const foreign = await addTag(bravoClient.id, unique('Bravo Tag'), {
      token: world.bea.token,
      key: 'bravo',
    });
    const before = await stored();
    for (const command of [TAG.link(open.id, foreign), TAG.unlink(open.id, foreign)]) {
      // oxlint-disable-next-line no-await-in-loop -- each refusal measured alone
      expect(outcome(await sendWithCredential(secret, command)), command[0]).toEqual(NO_TAG);
    }
    expect(await stored()).toEqual(before);
  });
});
