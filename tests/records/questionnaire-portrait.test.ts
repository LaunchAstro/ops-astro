// SPDX-License-Identifier: AGPL-3.0-only
//
// A finished voice pack's portrait (#4210), a security proof: only a person who manages that
// client's questionnaire writes one, only once the pack is finished, and only with the client's own
// words in it. The client reads the latest. The application never changes or removes one, and
// erasing the client's record takes it. All made up.

import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { gradedPack } from '../acceptance/voice-pack-seed.ts';
import { agentPath, bearer, call, serverUrl, type Answer } from '../acceptance/world.ts';
import { connect, type BusinessId } from '../../packages/core-records/src/tenancy/database.ts';
import {
  as,
  harness,
  outcome,
  tia,
  tiaToken,
  useClientsWorld,
} from '../authority/c32-clients-world.ts';
import { grantManageAtClient } from './brand-voice-upgrade-world.ts';
import { clientPerson } from './brand-voice-world.ts';
import { eraseIn } from './client-voice-erasure-world.ts';
import { madeUpPortrait } from './questionnaire-pack-made-up.ts';
import { OK } from './questionnaire-pack-world.ts';

useClientsWorld();

const CANARY = 'CANARY-portrait';
type Pack = Awaited<ReturnType<typeof gradedPack>>;

const portray = async (
  pack: Pack,
  portrait: unknown = madeUpPortrait(CANARY),
  token: string = harness.world.ada.token,
): Promise<Answer> =>
  await as('/voice_pack/portrait', { operationId: randomUUID(), ...pack, portrait }, token);

const finishedPack = async (): Promise<Pack> => {
  const pack = await gradedPack(harness.world);
  const done = await as('/voice_pack/mark_ready', { operationId: randomUUID(), ...pack });
  expect(outcome(done)).toEqual(OK);
  return pack;
};

const count = async (clientId: string): Promise<number> => {
  const [row] = await harness.world.db.admin.execute<{ readonly n: number }>(
    'select count(*)::int as n from public.voice_pack_portraits where client_id = $1',
    [clientId],
  );
  return row?.n ?? -1;
};

describe.skipIf(serverUrl === undefined)('a finished voice pack’s portrait', () => {
  it('waits for the finish, then the client reads the latest one written', async () => {
    const pack = await gradedPack(harness.world);
    expect(outcome(await portray(pack))).toEqual({ status: 409, code: 'VOICE_PACK_NOT_FINISHED' });
    await as('/voice_pack/mark_ready', { operationId: randomUUID(), ...pack });
    const { clientId } = pack;
    const person = await clientPerson(clientId);
    const portrait = async () =>
      (await as('/voice_pack/get', { clientId }, person.token)).body['portrait'];
    expect(await portrait()).toBeNull();
    const written = await portray(pack);
    expect(outcome(written)).toEqual(OK);
    expect(written.text).not.toContain(CANARY);
    expect(await portrait()).toBe(madeUpPortrait(CANARY));
    expect(outcome(await portray(pack, madeUpPortrait('A second one')))).toEqual(OK);
    expect(await portrait()).toBe(madeUpPortrait('A second one'));
  });

  it('refuses words the client never said, naming the quote’s place and quoting none of it', async () => {
    const pack = await finishedPack();
    const quotes = [CANARY, CANARY, CANARY].map((word) => `${word} was never said`);
    const refused = await portray(pack, madeUpPortrait(CANARY, quotes));
    expect(outcome(refused)).toEqual({ status: 422, code: 'FIELD_VALUE_INVALID' });
    expect(refused.body['names']).toEqual(['portrait']);
    expect(refused.text).toContain('Quote 1');
    expect(refused.text).not.toContain(CANARY);
    expect(await count(pack.clientId)).toBe(0);
    const audited = await harness.world.db.admin.execute<Record<string, unknown>>(
      "select * from public.audit_events where command = 'voice_pack.portrait'",
    );
    expect(audited.length).toBeGreaterThan(0);
    expect(JSON.stringify(audited)).not.toContain(CANARY);
  });
});

describe.skipIf(serverUrl === undefined)('who may write a finished voice pack’s portrait', () => {
  it('is not a client login’s, a teammate’s without the key or an agent’s; another client is an id naming nothing', async () => {
    const [mine, other] = [await finishedPack(), await finishedPack()];
    const person = await clientPerson(mine.clientId);
    for (const token of [person.token, harness.world.mia.token])
      // oxlint-disable-next-line no-await-in-loop -- one caller after another
      expect(outcome(await portray(mine, undefined, token))).toEqual({
        status: 403,
        code: 'SCOPE_NOT_GRANTED',
      });
    const agent = await call(
      harness.world.api,
      agentPath('alpha', '/voice_pack/portrait'),
      { operationId: randomUUID(), ...mine, portrait: madeUpPortrait(CANARY) },
      bearer(harness.world.agent.token),
    );
    expect(outcome(agent)).toEqual({ status: 403, code: 'DELEGATION_EXCLUDES_OPERATION' });

    await grantManageAtClient(tia, mine.clientId);
    const fake = randomUUID();
    const foreign = await portray(other, undefined, tiaToken);
    const nothing = await portray({ ...other, clientId: fake }, undefined, tiaToken);
    expect(foreign.status).toBeGreaterThanOrEqual(400);
    expect(foreign.text.replaceAll(other.clientId, 'ID')).toBe(nothing.text.replaceAll(fake, 'ID'));
    const crossed = await portray({ ...mine, packId: other.packId }, undefined, tiaToken);
    expect(outcome(crossed)).toEqual({ status: 404, code: 'NOT_FOUND' });
    expect([await count(mine.clientId), await count(other.clientId)]).toEqual([0, 0]);
    expect(outcome(await portray(mine, undefined, tiaToken))).toEqual(OK);
  });
});

describe.skipIf(serverUrl === undefined)('a voice pack’s portrait once it is written', () => {
  it('is never changed or removed by the application, and goes with its client’s record alone', async () => {
    const [erased, kept] = [await finishedPack(), await finishedPack()];
    for (const pack of [erased, kept])
      // oxlint-disable-next-line no-await-in-loop -- one client after another
      expect(outcome(await portray(pack))).toEqual(OK);
    const { alpha, db } = harness.world;
    for (const statement of [
      "update public.voice_pack_portraits set body = 'x'",
      'delete from public.voice_pack_portraits',
    ]) {
      const attempt = db.app.withBusiness(alpha, async (tx) => await tx.query(statement));
      // oxlint-disable-next-line no-await-in-loop -- one statement after another
      await expect(attempt, statement).rejects.toMatchObject({ code: '42501' });
    }
    const connection = connect(db.appUrl, { source: 'erasure' });
    try {
      await connection.withBusiness(alpha as BusinessId, async (tx) => {
        await eraseIn(tx, alpha, erased.clientId);
      });
    } finally {
      await connection.close();
    }
    expect([await count(erased.clientId), await count(kept.clientId)]).toEqual([0, 1]);
  });
});
