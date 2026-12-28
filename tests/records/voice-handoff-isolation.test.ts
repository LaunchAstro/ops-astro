// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: Operator handoff requires questionnaire manage at the client, refuses client logins and agents, and discloses no sibling or foreign business client.
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { executeRead } from '../../packages/core-commands/src/reads/execute.ts';
import { agentPath, bearer, call, serverUrl } from '../acceptance/world.ts';
import {
  as,
  harness,
  outcome,
  tia,
  tiaToken,
  useClientsWorld,
} from '../authority/c32-clients-world.ts';
import { freshClient } from './client-record-world.ts';
import { clientPerson, grantAtClient } from './brand-voice-world.ts';
import { start, send, scannedComplete } from './client-references-world.ts';
import { grantTo } from '../commands/fixture.ts';
import { READY_AT, fill, submit } from './brand-voice-submit-world.ts';

useClientsWorld();

describe.skipIf(serverUrl === undefined)('voice-handoff isolation', () => {
  it('an operator is told by name that the client has not submitted', async () => {
    const client = await freshClient('Handoff Unsubmitted');
    expect(outcome(await as('/questionnaire/handoff', { clientId: client.id }))).toEqual({
      status: 409,
      code: 'VOICE_NOT_SUBMITTED',
    });
  });

  it('a client login and a teammate without manage receive no client content', async () => {
    const client = await freshClient('Handoff Private');
    const person = await clientPerson(client.id);
    for (const token of [person.token, harness.world.mia.token]) {
      // oxlint-disable-next-line no-await-in-loop -- exercise each caller against the same client
      const answer = await as('/questionnaire/handoff', { clientId: client.id }, token);
      expect(answer.status).toBe(403);
      expect(answer.text).not.toContain(client.id);
      expect(answer.body).not.toHaveProperty('handoff');
    }
  });
});

describe.skipIf(serverUrl === undefined)('handoff client and agent boundaries', () => {
  it('a manage grant at one client discloses no other client or business', async () => {
    const own = await freshClient('Handoff Own');
    const sibling = await freshClient('Handoff Sibling');
    const foreign = await freshClient('Handoff Foreign', harness.world.bea.token, 'bravo');
    await harness.world.db.app.withBusiness(harness.world.alpha, async (tx) => {
      await grantTo(tx, tia, 'manage', { kind: 'party', id: own.id }, false, 'questionnaire');
    });
    expect(outcome(await as('/questionnaire/handoff', { clientId: own.id }, tiaToken))).toEqual({
      status: 409,
      code: 'VOICE_NOT_SUBMITTED',
    });
    for (const clientId of [sibling.id, foreign.id, randomUUID()]) {
      // oxlint-disable-next-line no-await-in-loop -- each crossing must have its own refusal
      const answer = await as('/questionnaire/handoff', { clientId }, tiaToken);
      expect(outcome(answer)).toEqual({ status: 404, code: 'NOT_FOUND' });
      expect(answer.text).not.toContain(clientId);
      expect(answer.body).not.toHaveProperty('handoff');
    }
  });

  it('an agent cannot invoke the operator handoff', async () => {
    const client = await freshClient('Handoff Agent');
    const answer = await call(
      harness.world.api,
      agentPath('alpha', '/questionnaire/handoff'),
      { operationId: randomUUID(), clientId: client.id },
      bearer(harness.world.agent.token),
    );
    expect(outcome(answer)).toEqual({ status: 403, code: 'DELEGATION_EXCLUDES_OPERATION' });
    expect(answer.body).not.toHaveProperty('handoff');
  });
});

describe.skipIf(serverUrl === undefined)('handoff business boundaries', () => {
  it('a business-wide manager sees a foreign client exactly as a fabricated id', async () => {
    const client = await freshClient('Handoff Other Business', harness.world.bea.token, 'bravo');
    const foreign = await as('/questionnaire/handoff', { clientId: client.id });
    const missing = await as('/questionnaire/handoff', { clientId: randomUUID() });
    expect(outcome(foreign)).toEqual({ status: 404, code: 'NOT_FOUND' });
    expect(missing.body).toEqual(foreign.body);
    expect(foreign.text).not.toContain(client.id);
    expect(foreign.body).not.toHaveProperty('handoff');
  });
});

describe.skipIf(serverUrl === undefined)('handoff without configured reference storage', () => {
  it('refuses a submitted snapshot without disclosing any of its content', async () => {
    const client = await freshClient('Handoff Reader Unavailable');
    const person = await clientPerson(client.id);
    await grantAtClient(tia, client.id, 'questionnaire', 'write');
    const upload = await start(client.id);
    send(upload.detail);
    expect((await scannedComplete(upload.referenceId)).status).toBe(200);
    await fill(client.id, READY_AT, person.actorId, 'CANARY-unavailable-reader');
    expect(outcome(await submit(client.id, { token: person.token }))).toEqual({
      status: 200,
      code: 'ok',
    });
    const { world } = harness;
    const read = await executeRead(world.db.app, world.alpha, world.ada.presented, {
      read: 'questionnaire.handoff',
      clientId: client.id,
    });
    expect(read).toMatchObject({ refused: true, code: 'MEDIA_STORE_OFF' });
    expect(read).not.toHaveProperty('handoff');
    expect(JSON.stringify(read)).not.toContain('CANARY-unavailable-reader');
  });
});
