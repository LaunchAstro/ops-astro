// SPDX-License-Identifier: AGPL-3.0-only
/* eslint-disable max-lines-per-function -- one suite on one world, its cases in order */
//
// Voice-pack isolation, a security proof (#2739): two businesses, two clients in the first. A
// teammate holds `questionnaire:manage` at one client of the first business only, and the second
// business's owner holds it across that business alone. Nobody publishes onto, reads or counts
// another client's pack: a client out of reach is answered exactly as an id naming nothing, over
// the person route and the command line. A client's own login, a teammate who may only read and an
// agent publish nothing at all, and one client's package never fits another. All made up.

import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { agentPath, bearer, call, serverUrl } from '../acceptance/world.ts';
import {
  harness,
  outcome,
  tia,
  tiaToken,
  useClientsWorld,
} from '../authority/c32-clients-world.ts';
import { cliAs, cliCode, grantAtClient } from './brand-voice-world.ts';
import { grantManageAtClient } from './brand-voice-upgrade-world.ts';
import {
  OK,
  grantDocs,
  handoffFingerprint,
  packBody,
  packCount,
  packsStored,
  publish,
  submittedClient,
  type Key,
  type SubmittedClient,
} from './questionnaire-pack-world.ts';

useClientsWorld();

interface Caller {
  readonly name: string;
  readonly token: string;
  readonly key: Key;
}

describe.skipIf(serverUrl === undefined)('voice-pack isolation', () => {
  let a: SubmittedClient;
  let a2: SubmittedClient;
  let b: SubmittedClient;
  let teammate: Caller;
  let bravoOwner: Caller;
  const fingerprints = new Map<string, string>();
  const printOf = (client: SubmittedClient): string => fingerprints.get(client.clientId) ?? '';

  beforeAll(async () => {
    if (serverUrl === undefined) return;
    a = await submittedClient('Pack Iso Alpha One');
    a2 = await submittedClient('Pack Iso Alpha Two');
    b = await submittedClient('Pack Iso Bravo', 'bravo');
    await grantManageAtClient(harness.world.bea, undefined, 'bravo');
    await grantDocs(harness.world.bea, 'bravo');
    for (const { clientId, key } of [a, a2, b])
      // oxlint-disable-next-line no-await-in-loop -- one client after another
      fingerprints.set(clientId, await handoffFingerprint(clientId, key));
    await grantManageAtClient(tia, a.clientId);
    await grantDocs(tia);
    await grantAtClient(harness.world.mia, a.clientId, 'questionnaire', 'read');
    teammate = { name: 'alpha teammate', token: tiaToken, key: 'alpha' };
    bravoOwner = { name: 'bravo owner', token: harness.world.bea.token, key: 'bravo' };
  }, 180_000);

  it('a client out of reach is answered exactly as an id naming nothing, and gets no pack', async () => {
    const before = await packsStored();
    for (const [caller, target] of [
      [teammate, a2],
      [teammate, b],
      [bravoOwner, a],
      [bravoOwner, a2],
    ] as const) {
      const name = `${caller.name} -> ${target.marker}`;
      const body = packBody(target.clientId, printOf(target));
      // oxlint-disable-next-line no-await-in-loop -- one crossing after another
      const foreign = await publish(body, caller.token, caller.key);
      const fake = randomUUID();
      // oxlint-disable-next-line no-await-in-loop -- its twin with a fabricated id
      const nothing = await publish(
        { ...body, operationId: randomUUID(), clientId: fake },
        caller.token,
        caller.key,
      );
      expect(foreign.status, name).toBeGreaterThanOrEqual(400);
      expect(foreign.text.replaceAll(target.clientId, 'ID'), name).toBe(
        nothing.text.replaceAll(fake, 'ID'),
      );
      expect(foreign.text, name).not.toContain(target.marker);
      // oxlint-disable-next-line no-await-in-loop -- the command line, the same caller
      const cli = await cliAs(caller.token, caller.key).run('voice_pack.publish', {
        ...body,
        operationId: randomUUID(),
      });
      expect([cli.status, cliCode(cli)], name).toEqual([foreign.status, foreign.code]);
    }
    expect(await packsStored()).toBe(before);
  });

  it('a person of one business is refused on the other business’s route', async () => {
    const before = await packsStored();
    const refused = await publish(packBody(b.clientId, printOf(b)), tiaToken, 'bravo');
    expect(refused.status).toBeGreaterThanOrEqual(400);
    expect(refused.text).not.toContain(b.marker);
    expect(await packsStored()).toBe(before);
  });

  it('a client’s own login, a teammate who may only read and an agent publish nothing', async () => {
    const before = await packsStored();
    const body = packBody(a.clientId, printOf(a));
    for (const token of [a.person.token, a2.person.token, harness.world.mia.token]) {
      // oxlint-disable-next-line no-await-in-loop -- each caller against the same client
      const refused = await publish({ ...body, operationId: randomUUID() }, token);
      expect(outcome(refused)).toEqual({ status: 403, code: 'SCOPE_NOT_GRANTED' });
      expect(refused.text).not.toContain(a.marker);
    }
    const agent = await call(
      harness.world.api,
      agentPath('alpha', '/voice_pack/publish'),
      { ...body, operationId: randomUUID() },
      bearer(harness.world.agent.token),
    );
    expect(outcome(agent)).toEqual({ status: 403, code: 'DELEGATION_EXCLUDES_OPERATION' });
    expect(await packsStored()).toBe(before);
  });

  it('one client’s package is refused on another, though the caller may publish for both', async () => {
    const { token } = harness.world.ada;
    const crossed = await publish(packBody(a2.clientId, printOf(a)), token);
    expect(outcome(crossed)).toEqual({ status: 409, code: 'VOICE_PACK_SOURCE_CHANGED' });
    expect(crossed.text).not.toContain(a.marker);
    expect(await packCount(a2.clientId)).toBe(0);
  });

  it('each caller publishes for the one client its key reaches, and no other client changes', async () => {
    const mine = await publish(packBody(a.clientId, printOf(a)), tiaToken);
    expect(outcome(mine)).toEqual(OK);
    const theirs = await publish(packBody(b.clientId, printOf(b)), bravoOwner.token, 'bravo');
    expect(outcome(theirs)).toEqual(OK);
    for (const [client, held] of [
      [a, 1],
      [a2, 0],
      [b, 1],
    ] as const)
      // oxlint-disable-next-line no-await-in-loop -- one client after another
      expect(await packCount(client.clientId), client.marker).toBe(held);
    for (const [key, businessId, own] of [
      ['alpha', harness.world.alpha, a],
      ['bravo', harness.world.bravo, b],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- what the application sees in each business
      const seen = await harness.world.db.app.withBusiness(
        businessId,
        async (tx) =>
          await tx.query<{ readonly id: string }>(
            'select client_id::text as id from public.brand_voice_packs',
          ),
      );
      expect(seen, key).toEqual([{ id: own.clientId }]);
    }
  });
});
