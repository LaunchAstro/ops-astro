// SPDX-License-Identifier: AGPL-3.0-only
/* eslint-disable max-lines-per-function -- one suite on one world, its cases in order */
//
// A voice pack published while something else runs (#2739), each on its own connection and
// ordered by what the database reports, never by a sleep. An answer held open makes the publish
// wait, and the publish is then refused, as the answer it did not see is there; an archive held
// open does the same. Two publishes of one round, both seen waiting at the client's row before it
// is let go, leave one pack. All made up.

import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { saveVoiceAnswer } from '../../packages/core-records/src/voice/answers-store.ts';
import { bearer, call, personPath, serverUrl, type World } from '../acceptance/world.ts';
import { harness, outcome, useClientsWorld } from '../authority/c32-clients-world.ts';
import { hold, waitingOn } from '../support/lock-waits.ts';
import { VERSION, said } from './brand-voice-world.ts';
import { filledCodes } from './brand-voice-submit-world.ts';
import { CLIENT_LOCK, atClientLock } from './questionnaire-pack-at-once.ts';
import {
  OK,
  handoffFingerprint,
  packBody,
  packCount,
  publish,
  submittedClient,
} from './questionnaire-pack-world.ts';

useClientsWorld();

describe.skipIf(serverUrl === undefined)('a voice pack published while something else runs', () => {
  it('an answer held open makes the publish wait, and the publish is refused once it is saved', async () => {
    const client = await submittedClient('Pack Race Answer');
    const body = packBody(client.clientId, await handoffFingerprint(client.clientId));
    const { db, alpha } = harness.world;
    const held = await hold(db.appUrl, alpha, async (tx) => {
      const saved = await saveVoiceAnswer(tx, {
        clientId: client.clientId,
        version: VERSION,
        questionCode: filledCodes(1)[0] ?? '',
        value: said('', '', 'Saved while the pack waits'),
        actorId: client.person.actorId,
        operationId: randomUUID(),
      });
      expect(saved.ok).toBe(true);
    });
    const waiting = publish(body);
    try {
      await waitingOn(db.admin, 'transactionid', CLIENT_LOCK);
    } finally {
      await held.letGo();
    }
    expect(outcome(await waiting)).toEqual({ status: 409, code: 'VOICE_ANSWERS_CHANGED' });
    expect(await packCount(client.clientId)).toBe(0);
  });

  it('an archive held open makes the publish wait, and the publish is refused once it commits', async () => {
    const client = await submittedClient('Pack Race Archive');
    const body = packBody(client.clientId, await handoffFingerprint(client.clientId));
    const { db, alpha } = harness.world;
    const held = await hold(db.appUrl, alpha, async (tx) => {
      await tx.query(
        `update public.clients set archived_at = now(), archived_by_actor_id = $3
          where business_id = $1 and id = $2`,
        [alpha, client.clientId, harness.world.ada.actorId],
      );
    });
    const waiting = publish(body);
    try {
      await waitingOn(db.admin, 'transactionid', CLIENT_LOCK);
    } finally {
      await held.letGo();
    }
    expect(outcome(await waiting)).toEqual({ status: 409, code: 'CLIENT_ARCHIVED' });
    expect(await packCount(client.clientId)).toBe(0);
  });

  it('two publishes of one round at once leave one pack, the other refused by name', async () => {
    const client = await submittedClient('Pack Race Twice');
    const fingerprint = await handoffFingerprint(client.clientId);
    const { token } = harness.world.ada;
    const answers = await atClientLock(
      client.clientId,
      ['One', 'Other'].map((marker) => async (api: World['api']) => {
        const body = packBody(client.clientId, fingerprint, marker);
        return await call(api, personPath('alpha', '/voice_pack/publish'), body, bearer(token));
      }),
    );
    expect(answers.map((one) => outcome(one)).toSorted((x, y) => x.status - y.status)).toEqual([
      OK,
      { status: 409, code: 'VOICE_PACK_ROUND_TAKEN' },
    ]);
    expect(await packCount(client.clientId)).toBe(1);
  });
});
