// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: client_tag.list answers this business's client tags by name, never a task tag or another business's; a person holding nothing is refused, a client login told NOT_FOUND, and no agent reads it.
/* eslint-disable max-lines-per-function -- one suite on one world, its cases in order */
//
// The business's client tags, the list a client's tag box offers as a
// teammate types: `client_tag.list` answers this business's client tags by
// name, names only, never a task tag and never another business's. A team
// member whose grants reach a client reads it; a person holding nothing is
// refused SCOPE_NOT_GRANTED, a client login is told NOT_FOUND, and an agent
// never reads it. Every name is made up.

import { describe, expect, it } from 'vitest';
import { DELEGATION_HEADER } from '../../packages/core-wire/src/surface.ts';
import { agentPath, bearer, call, serverUrl } from '../acceptance/world.ts';
import {
  clientToken,
  harness,
  outcome,
  tiaToken,
  useClientsWorld,
} from '../authority/c32-clients-world.ts';
import { delegationFor, freshClient, standingCredential } from './client-record-world.ts';
import { send, sendWithCredential } from './client-contacts-commands-world.ts';
import { addTag, listClientTags, unique } from './client-tags-world.ts';

useClientsWorld();

const OK = { status: 200, code: 'ok' };

interface Listed {
  readonly recordId: string;
  readonly name: string;
}

async function tagsFor(token: string, key = 'alpha'): Promise<readonly Listed[]> {
  const answer = await listClientTags(token, key);
  expect(outcome(answer), `client_tag.list ${key}`).toEqual(OK);
  return answer.body['tags'] as readonly Listed[];
}

describe.skipIf(serverUrl === undefined)("the business's client tags", () => {
  it("client_tag.list answers this business's client tags by name; task tags and a second business's never appear", async () => {
    const { world } = harness;
    const client = await freshClient('Listed Tags');
    const zeta = await addTag(client.id, unique('zeta Retail'));
    const alpha = await addTag(client.id, unique('Alpha Dental'));
    const taskTagName = unique('Urgent');
    expect(outcome(await send(['/tag/create', { name: taskTagName }]))).toEqual(OK);
    const bravoName = unique('Bravo Only Tag');
    const bravoClient = await freshClient('Bravo Listed', world.bea.token, 'bravo');
    const bravo = await addTag(bravoClient.id, bravoName, { token: world.bea.token, key: 'bravo' });

    const listed = await tagsFor(world.ada.token);
    const ids = listed.map((row) => row.recordId);
    expect(ids).toContain(alpha);
    expect(ids).toContain(zeta);
    expect(ids.indexOf(alpha)).toBeLessThan(ids.indexOf(zeta));
    expect(Object.keys(listed[0] ?? {}).toSorted()).toEqual(['name', 'recordId', 'revision']);
    const names = listed.map((row) => row.name.toLowerCase());
    expect(names).toEqual(names.toSorted());
    const raw = JSON.stringify(listed);
    expect(raw).not.toContain(taskTagName);
    expect(raw).not.toContain(bravo);
    expect(raw).not.toContain(bravoName);

    const theirs = await tagsFor(world.bea.token, 'bravo');
    expect(theirs.map((row) => row.recordId)).toContain(bravo);
    expect(JSON.stringify(theirs)).not.toContain(alpha);
  });

  it('a person holding nothing is refused SCOPE_NOT_GRANTED, a client login NOT_FOUND, and an agent never reads it', async () => {
    const client = await freshClient('Hidden Tags');
    const hidden = unique('Hidden Tag');
    await addTag(client.id, hidden);
    const nothing = await listClientTags(tiaToken);
    expect(outcome(nothing)).toEqual({ status: 403, code: 'SCOPE_NOT_GRANTED' });
    expect(nothing.body['tags']).toBeUndefined();
    const outsider = await listClientTags(clientToken);
    expect(outcome(outsider)).toEqual({ status: 404, code: 'NOT_FOUND' });
    expect(JSON.stringify(outsider.body)).not.toContain(hidden);
    // The agent signed in, its live delegation for this client's record sent
    // alongside: the read is not one a delegation carries.
    const live = await delegationFor(client.id, 'tags_read');
    const read = agentPath('alpha', '/client_tag/list');
    const { api, agent: login } = harness.world;
    const delegated = await call(
      api,
      read,
      {},
      { ...bearer(login.token), [DELEGATION_HEADER]: live },
    );
    expect(outcome(delegated)).toEqual({ status: 403, code: 'DELEGATION_EXCLUDES_OPERATION' });
    expect(delegated.body['tags']).toBeUndefined();
    // A standing credential that signs in, as its tag write shows, never reads it either.
    const secret = await standingCredential();
    const wrote = await sendWithCredential(secret, [
      '/record/create',
      {
        type: 'client_tag',
        clientRecordId: client.id,
        fields: { name: hidden },
      },
    ]);
    expect(outcome(wrote)).toEqual(OK);
    const standing = await call(api, read, {}, bearer(secret));
    expect(standing.status).toBeGreaterThan(401);
    expect(standing.status).toBeLessThan(500);
    expect(standing.body['tags']).toBeUndefined();
    expect(JSON.stringify(standing.body)).not.toContain(hidden);
  });
});
