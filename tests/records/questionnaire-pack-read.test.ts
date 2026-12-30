// SPDX-License-Identifier: AGPL-3.0-only
/* eslint-disable max-lines-per-function -- one suite on one world, its cases in order */
//
// Reading a client's voice pack (#4205), with its isolation, a security proof. The client's own
// login and a teammate holding `questionnaire:read` at that client read where the pack stands
// and the pack itself, whole, and nothing of how it was made. Two businesses and two clients in
// the first: nobody reads or counts another client's pack, and a client out of reach is answered
// exactly as an id naming nothing. A teammate without the key and an agent read nothing. A key
// taken away stops the next read. Every name, answer and pack is made up.

import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import type { Answer } from '../acceptance/world.ts';
import { agentPath, bearer, call, serverUrl } from '../acceptance/world.ts';
import {
  as,
  harness,
  outcome,
  tia,
  tiaToken,
  useClientsWorld,
} from '../authority/c32-clients-world.ts';
import { cliAs, cliCode, grantAtClient } from './brand-voice-world.ts';
import { grantManageAtClient } from './brand-voice-upgrade-world.ts';
import { freshClient } from './client-record-world.ts';
import { madeUpParts, madeUpSamples } from './questionnaire-pack-made-up.ts';
import {
  OK,
  grantDocs,
  handoffFingerprint,
  packBody,
  publish,
  submittedClient,
  type Key,
  type SubmittedClient,
} from './questionnaire-pack-world.ts';

useClientsWorld();

const read = async (
  clientId: string,
  token: string = harness.world.ada.token,
  key: Key = 'alpha',
): Promise<Answer> => await as('/voice_pack/get', { clientId }, token, key);

/** A submitted client with a published pack, its own marker in every text of it. */
async function packed(
  name: string,
  key: Key = 'alpha',
): Promise<SubmittedClient & { readonly text: string }> {
  const client = await submittedClient(name, key);
  const text = `CANARY-pack-read-${randomUUID().slice(0, 8)}`;
  const owner = key === 'alpha' ? harness.world.ada : harness.world.bea;
  const body = packBody(client.clientId, await handoffFingerprint(client.clientId, key), text);
  expect(outcome(await publish(body, owner.token, key)), `${name}'s pack`).toEqual(OK);
  return { ...client, text };
}

describe.skipIf(serverUrl === undefined)('where a client’s voice pack stands', () => {
  it('is told before a submit, after one, and once the pack is published', async () => {
    const unsubmitted = await freshClient('Pack Read Unsubmitted');
    const none = await read(unsubmitted.id);
    expect(outcome(none)).toEqual(OK);
    expect(none.body).toMatchObject({ standing: 'not_submitted', pack: null });

    const client = await submittedClient('Pack Read Awaiting');
    const waiting = await read(client.clientId, client.person.token);
    expect(waiting.body).toMatchObject({ standing: 'awaiting_preparation', pack: null });

    const body = packBody(client.clientId, await handoffFingerprint(client.clientId));
    expect(outcome(await publish(body))).toEqual(OK);
    const ready = await read(client.clientId, client.person.token);
    expect(ready.body).toMatchObject({ clientId: client.clientId, standing: 'ready_for_review' });
  });

  it('gives the client and a teammate with the key the whole pack, and nothing of how it was made', async () => {
    const client = await packed('Pack Read Whole');
    await grantAtClient(tia, client.clientId, 'questionnaire', 'read');
    const samples = madeUpSamples(client.text).map(
      ({ from_levers: _levers, source_ids: _sources, ...shown }) => shown,
    );
    for (const token of [client.person.token, tiaToken, harness.world.ada.token]) {
      // oxlint-disable-next-line no-await-in-loop -- one reader after another
      const answer = await read(client.clientId, token);
      expect(outcome(answer)).toEqual(OK);
      const pack = answer.body['pack'] as Record<string, unknown>;
      expect(Object.keys(pack).toSorted()).toEqual([
        'packId',
        'parts',
        'publishedAt',
        'round',
        'samples',
        'version',
      ]);
      expect(pack['parts']).toEqual(madeUpParts(client.text));
      expect(pack['samples']).toEqual(samples);
      expect(pack['round']).toBe(0);
    }
    const audited = await harness.world.db.admin.execute<Record<string, unknown>>(
      "select * from public.audit_events where command = 'voice_pack.get' and subject_record_id = $1",
      [client.clientId],
    );
    expect(audited.length).toBeGreaterThan(0);
    expect(JSON.stringify(audited)).not.toContain(client.text);
  });

  it('leaves the settings a part’s writer keeps out of the answer itself', async () => {
    const client = await submittedClient('Pack Read Settings');
    const body = packBody(client.clientId, await handoffFingerprint(client.clientId));
    const settings = '---\nlever: tone\nstatus: CANARY-writer-settings\n---\n';
    const kept = '# Tone\n\nWarm.\n\n---\n\nPlain.\n';
    const parts = { ...madeUpParts('A made-up pack'), tone: `${settings}${kept}` };
    expect(outcome(await publish({ ...body, parts }))).toEqual(OK);
    for (const token of [client.person.token, harness.world.ada.token]) {
      // oxlint-disable-next-line no-await-in-loop -- one reader after another
      const answer = await read(client.clientId, token);
      expect(answer.text).not.toContain('CANARY-writer-settings');
      expect((answer.body['pack'] as { parts: Record<string, string> }).parts['tone']).toBe(kept);
    }
  });

  it('is refused to a client’s login once its key is taken away', async () => {
    const client = await packed('Pack Read Revoked');
    expect(outcome(await read(client.clientId, client.person.token))).toEqual(OK);
    await harness.world.db.admin.execute(
      `update public.grants set revoked_at = greatest(now(), granted_at)
        where scope_kind = 'party' and scope_id = $1`,
      [client.clientId],
    );
    const refused = await read(client.clientId, client.person.token);
    expect(refused.status).toBeGreaterThanOrEqual(400);
    expect(refused.text).not.toContain(client.text);
  });
});

describe.skipIf(serverUrl === undefined)('voice-pack read isolation', () => {
  type Packed = Awaited<ReturnType<typeof packed>>;
  let a: Packed;
  let a2: Packed;
  let b: Packed;

  beforeAll(async () => {
    if (serverUrl === undefined) return;
    await grantManageAtClient(harness.world.bea, undefined, 'bravo');
    await grantDocs(harness.world.bea, 'bravo');
    a = await packed('Pack Read Iso One');
    a2 = await packed('Pack Read Iso Two');
    b = await packed('Pack Read Iso Bravo', 'bravo');
    await grantAtClient(tia, a.clientId, 'questionnaire', 'read');
  }, 180_000);

  it('a client out of reach is answered exactly as an id naming nothing, with nothing of its pack', async () => {
    for (const [name, token, target] of [
      ['a client’s login, its neighbour', a.person.token, a2],
      ['a client’s login, another business', a.person.token, b],
      ['a teammate, the wrong client', tiaToken, a2],
      ['a teammate, another business', tiaToken, b],
      ['the owner, another business', harness.world.ada.token, b],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- one crossing after another
      const foreign = await read(target.clientId, token);
      const fake = randomUUID();
      // oxlint-disable-next-line no-await-in-loop -- its twin with a fabricated id
      const nothing = await read(fake, token);
      expect(outcome(foreign), name).toEqual({ status: 404, code: 'NOT_FOUND' });
      expect(foreign.text.replaceAll(target.clientId, 'ID'), name).toBe(
        nothing.text.replaceAll(fake, 'ID'),
      );
      expect(foreign.text, name).not.toContain(target.text);
      // oxlint-disable-next-line no-await-in-loop -- the command line, the same caller
      const cli = await cliAs(token).run('voice_pack.get', { clientId: target.clientId });
      expect([cli.status, cliCode(cli)], name).toEqual([404, 'NOT_FOUND']);
    }
  });

  it('a teammate without the key and an agent read nothing', async () => {
    const teammate = await read(a.clientId, harness.world.mia.token);
    expect(outcome(teammate)).toEqual({ status: 403, code: 'SCOPE_NOT_GRANTED' });
    expect(teammate.text).not.toContain(a.text);
    const agent = await call(
      harness.world.api,
      agentPath('alpha', '/voice_pack/get'),
      { operationId: randomUUID(), clientId: a.clientId },
      bearer(harness.world.agent.token),
    );
    expect(outcome(agent)).toEqual({ status: 403, code: 'DELEGATION_EXCLUDES_OPERATION' });
    expect(agent.text).not.toContain(a.text);
  });

  it('each reader’s own answer holds its own client’s pack alone', async () => {
    for (const [token, key, own, others] of [
      [a.person.token, 'alpha', a, [a2, b]],
      [a2.person.token, 'alpha', a2, [a, b]],
      [b.person.token, 'bravo', b, [a, a2]],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- one reader after another
      const answer = await read(own.clientId, token, key);
      expect(outcome(answer), own.text).toEqual(OK);
      expect(answer.text).toContain(own.text);
      for (const other of others) expect(answer.text).not.toContain(other.text);
    }
  });
});
