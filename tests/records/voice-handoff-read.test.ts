// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: The real operator API and CLI return a submitted snapshot through the typed References seam, refuse changed and below-readiness answers, and audit each pull without content. The signed-download adapter is a stand-in until reference.sign_read exists.
import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { HandoffReference } from '../../packages/core-wire/src/index.ts';
import { serverUrl } from '../acceptance/world.ts';
import { as, harness, outcome, useClientsWorld } from '../authority/c32-clients-world.ts';
import { freshClient } from './client-record-world.ts';
import { answer, answersOf, cliAs, clientPerson, said } from './brand-voice-world.ts';
import { READY_AT, fill, filledCodes, submit } from './brand-voice-submit-world.ts';

const manifest = vi.hoisted(() => new Map<string, readonly HandoffReference[]>());
vi.mock('../../packages/core-commands/src/reads/handoff-references.ts', () => ({
  readHandoffReferences: (_tx: unknown, _session: unknown, clientId: string) =>
    Promise.resolve(manifest.get(clientId) ?? []),
}));

useClientsWorld();
const OK = { status: 200, code: 'ok' };

async function submittedClient() {
  const client = await freshClient('Handoff Submitted');
  const person = await clientPerson(client.id);
  await fill(client.id, READY_AT, person.actorId, 'CANARY-handoff-answer');
  expect(outcome(await submit(client.id, { token: person.token }))).toEqual(OK);
  return { client, person };
}

function reference(clientId: string): HandoffReference {
  const referenceId = randomUUID();
  return {
    referenceId,
    clientId,
    originalName: 'CANARY-handoff-file.txt',
    type: 'text/plain',
    byteCount: 12,
    digest: `sha256:${'a'.repeat(64)}`,
    status: 'ready',
    kind: 'writing',
    direction: 'keep',
    currentFit: 'current',
    likes: 'CANARY-handoff-note',
    dislikes: '',
    desiredChanges: '',
    download: {
      referenceId,
      url: 'https://example.invalid/signed-file',
      method: 'GET',
      expiresAt: '2026-12-10T08:30:00Z',
    },
  };
}

describe.skipIf(serverUrl === undefined)(
  'the operator handoff with the References reader connected',
  () => {
    it('returns the submitted snapshot and typed manifest, with one audit row containing no content', async () => {
      const { client, person } = await submittedClient();
      const file = reference(client.id);
      manifest.set(client.id, [file]);
      const held = await answersOf(client.id, person.token);
      const read = await as('/questionnaire/handoff', { clientId: client.id });
      expect(outcome(read)).toEqual(OK);
      expect(read.body['handoff']).toMatchObject({
        clientId: client.id,
        form: 'brand_voice',
        references: [file],
        submission: { answers: held['answers'], version: held['version'] },
      });
      const rows = await harness.world.db.admin.execute<Record<string, unknown>>(
        `select * from public.audit_events where command = 'questionnaire.handoff' and subject_record_id = $1`,
        [client.id],
      );
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ actor_id: harness.world.ada.actorId, outcome: 'applied' });
      const logged = JSON.stringify(rows);
      for (const text of ['CANARY-handoff', file.download.url, file.digest])
        expect(logged).not.toContain(text);
    });
  },
);

describe.skipIf(serverUrl === undefined)('handoff changes and command line', () => {
  it('refuses changed answers, then returns the new snapshot only after another submission', async () => {
    const { client, person } = await submittedClient();
    const code = filledCodes(1)[0] ?? '';
    expect(
      outcome(await answer(client.id, code, said('', '', 'Changed note'), { token: person.token })),
    ).toEqual(OK);
    const changed = await as('/questionnaire/handoff', { clientId: client.id });
    expect(outcome(changed)).toEqual({ status: 409, code: 'VOICE_ANSWERS_CHANGED' });
    expect(changed.text).not.toContain('Changed note');
    expect(outcome(await submit(client.id, { token: person.token }))).toEqual(OK);
    const again = await as('/questionnaire/handoff', { clientId: client.id });
    expect(outcome(again)).toEqual(OK);
    expect(again.text).toContain('Changed note');
  });

  it('refuses answers that fall below readiness after submission', async () => {
    const { client, person } = await submittedClient();
    const code = filledCodes(1)[0] ?? '';
    expect(outcome(await answer(client.id, code, said(''), { token: person.token }))).toEqual(OK);
    const read = await as('/questionnaire/handoff', { clientId: client.id });
    expect(outcome(read)).toEqual({ status: 409, code: 'VOICE_NOT_READY' });
    expect(read.body).not.toHaveProperty('handoff');
  });

  it('the command line uses the same operator read and refuses an invalid form', async () => {
    const { client } = await submittedClient();
    const cli = cliAs(harness.world.ada.token);
    const read = await cli.run('questionnaire.handoff', {
      clientId: client.id,
      form: 'brand_voice',
    });
    expect(read.status).toBe(200);
    expect(read.body).toHaveProperty('handoff');
    const refused = await cli.run('questionnaire.handoff', {
      clientId: client.id,
      form: 'wrong',
    });
    expect(refused.status).toBe(422);
  });
});
