// SPDX-License-Identifier: AGPL-3.0-only
/* eslint-disable max-lines-per-function -- one suite on one world, its cases in order */
//
// The business's client tags, the list a client's tag box offers as a
// teammate types: `client_tag.list` answers this business's client tags by
// name, names only, never a task tag and never another business's. A team
// member whose grants reach a client reads it; a person holding nothing is
// refused SCOPE_NOT_GRANTED, a client login is told NOT_FOUND, and an agent
// never reads it. Every name is made up.

import { describe, expect, it } from 'vitest';
import { agentPath, bearer, call, serverUrl } from '../acceptance/world.ts';
import {
  clientToken,
  credential,
  harness,
  outcome,
  tiaToken,
  useClientsWorld,
} from '../authority/c32-clients-world.ts';
import { freshClient, standingCredential } from './client-record-world.ts';
import { send } from './client-contacts-commands-world.ts';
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
    expect(Object.keys(listed[0] ?? {}).toSorted()).toEqual(['name', 'recordId']);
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
    const secret = await standingCredential();
    for (const [name, token] of [
      ['delegation', credential],
      ['standing credential', secret],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- each refusal measured alone
      const agent = await call(
        harness.world.api,
        agentPath('alpha', '/client_tag/list'),
        {},
        bearer(token),
      );
      expect(agent.status, name).toBeGreaterThanOrEqual(400);
      expect(agent.status, name).toBeLessThan(500);
      expect(agent.body['tags'], name).toBeUndefined();
    }
  });
});
