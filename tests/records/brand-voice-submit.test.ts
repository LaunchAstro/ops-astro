// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: Submitting the brand voice questionnaire: below 80 percent refused with the count still needed and nothing written; at 80 percent one submission with its answer snapshot and one audit event; a later answer leaves the snapshot alone and a second submit adds a row; a resend adds nothing; archived, teammate, reader and agent refused; the command line alike.
/* eslint-disable max-lines-per-function -- one suite on one world, its cases in order */
//
// Submitting a client's brand voice questionnaire. Below 80 percent of the questions answered
// a submit is refused with the count still needed and writes nothing; at 80 percent it writes
// one submission holding a snapshot of the answers and one audit event. The snapshot is the
// answers at that moment: a later change leaves it as it was, and submitting again adds a
// second submission. Submitting never locks the answers. A resend of one operation adds
// nothing; an archived client's submit is refused; a teammate and an agent never submit; the
// command line does what the route does. Every name and answer is made up.

import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { serverUrl } from '../acceptance/world.ts';
import {
  as,
  detailOf,
  outcome,
  tia,
  tiaToken,
  useClientsWorld,
} from '../authority/c32-clients-world.ts';
import { freshClient } from './client-record-world.ts';
import {
  VERSION,
  answer,
  answersOf,
  asAgent,
  cliAs,
  cliCode,
  clientPerson,
  grantAtClient,
  said,
  voiceDelegation,
} from './brand-voice-world.ts';
import {
  READY_AT,
  auditOf,
  fill,
  filledCodes,
  submissionCount,
  submissionsOf,
  submissionsStored,
  submit,
} from './brand-voice-submit-world.ts';

useClientsWorld();

const OK = { status: 200, code: 'ok' };
/** The first question a fill answers, which these proofs change after a submit. */
const FIRST = filledCodes(1)[0] ?? '';

describe.skipIf(serverUrl === undefined)("submitting a client's brand voice questionnaire", () => {
  it('one answer short of 80 percent, a submit is refused with the count still needed, and writes no submission and no applied audit event', async () => {
    const client = await freshClient('Submit Short');
    const person = await clientPerson(client.id);
    await fill(client.id, READY_AT - 1, person.actorId, 'Short');
    const before = await submissionsStored();
    const operationId = randomUUID();

    const refused = await submit(client.id, { token: person.token, operationId });
    expect(outcome(refused)).toEqual({ status: 409, code: 'VOICE_NOT_READY' });
    expect(refused.text).toMatch(/\b1 more question\b/u);
    expect(await submissionsStored()).toBe(before);
    expect((await auditOf(operationId)).outcomes).toEqual(['refused']);
  });

  it('a client with no answers is told every answer it still needs', async () => {
    const client = await freshClient('Submit Empty');
    const person = await clientPerson(client.id);
    const refused = await submit(client.id, { token: person.token });
    expect(outcome(refused)).toEqual({ status: 409, code: 'VOICE_NOT_READY' });
    expect(refused.text).toContain(`${READY_AT} more questions`);
    expect(await submissionCount(client.id)).toBe(0);
  });

  it('at 80 percent a submit writes one submission and one applied audit event naming no answer, and the read lists who and when without the answers', async () => {
    const client = await freshClient('Submit Ready');
    const person = await clientPerson(client.id);
    const marker = `CANARY-submit-${randomUUID().slice(0, 8)}`;
    await fill(client.id, READY_AT, person.actorId, marker);
    const operationId = randomUUID();

    const submitted = await submit(client.id, { token: person.token, operationId });
    expect(outcome(submitted)).toEqual(OK);
    const detail = detailOf(submitted);
    expect(detail).toMatchObject({ clientId: client.id, version: VERSION });
    expect(typeof detail['submissionId']).toBe('string');
    expect(submitted.text).not.toContain(marker);
    expect(await submissionCount(client.id)).toBe(1);

    const audit = await auditOf(operationId);
    expect(audit.outcomes).toEqual(['applied']);
    expect(audit.text).not.toContain(marker);

    const listed = await submissionsOf(client.id, person.token);
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({
      submissionId: detail['submissionId'],
      version: VERSION,
      submittedBy: person.actorId,
    });
    expect(Number.isNaN(Date.parse(String(listed[0]?.['submittedAt'])))).toBe(false);
    expect(listed[0]).not.toHaveProperty('answers');
    expect(JSON.stringify(listed)).not.toContain(marker);
  });

  it('the snapshot equals the answers at that moment; a later change leaves it untouched; a second submit adds a second submission', async () => {
    const client = await freshClient('Submit Snapshot');
    const person = await clientPerson(client.id);
    await fill(client.id, READY_AT, person.actorId, 'Snap');
    const at = (await answersOf(client.id, person.token))['answers'];
    expect(outcome(await submit(client.id, { token: person.token }))).toEqual(OK);

    // Submitting locks nothing: the answer changes, and the snapshot does not.
    const changed = await answer(client.id, FIRST, said('', '', 'Changed after'), {
      token: person.token,
    });
    expect(outcome(changed)).toEqual(OK);
    const first = await submissionsOf(client.id, person.token, 'alpha', true);
    expect(first).toHaveLength(1);
    expect(first[0]?.['answers']).toEqual(at);

    expect(outcome(await submit(client.id, { token: person.token }))).toEqual(OK);
    const both = await submissionsOf(client.id, person.token, 'alpha', true);
    expect(both).toHaveLength(2);
    const [newest, oldest] = both;
    expect(oldest?.['answers']).toEqual(at);
    expect(((newest?.['answers'] ?? {}) as Record<string, unknown>)[FIRST]).toEqual(
      said('', '', 'Changed after'),
    );
    expect(newest?.['submissionId']).not.toBe(oldest?.['submissionId']);
    expect(await submissionCount(client.id)).toBe(2);
  });

  it('a resend of one operation answers as the first did and adds no second submission', async () => {
    const client = await freshClient('Submit Resend');
    const person = await clientPerson(client.id);
    await fill(client.id, READY_AT, person.actorId, 'Resend');
    const operationId = randomUUID();
    const first = await submit(client.id, { token: person.token, operationId });
    expect(outcome(first)).toEqual(OK);
    const before = await submissionsStored();

    const again = await submit(client.id, { token: person.token, operationId });
    expect(outcome(again)).toEqual(OK);
    expect(detailOf(again)['submissionId']).toBe(detailOf(first)['submissionId']);
    expect(await submissionsStored()).toBe(before);
    expect(await submissionCount(client.id)).toBe(1);
  });

  it("an archived client's submit is refused CLIENT_ARCHIVED and writes nothing; its submissions still read", async () => {
    const client = await freshClient('Submit Archived');
    const person = await clientPerson(client.id);
    await fill(client.id, READY_AT, person.actorId, 'Archived');
    expect(outcome(await submit(client.id, { token: person.token }))).toEqual(OK);
    const archived = await as('/client/archive', {
      operationId: randomUUID(),
      clientId: client.id,
    });
    expect(outcome(archived)).toEqual(OK);

    const before = await submissionsStored();
    const refused = await submit(client.id, { token: person.token });
    expect(outcome(refused)).toEqual({ status: 409, code: 'CLIENT_ARCHIVED' });
    expect(await submissionsStored()).toBe(before);
    expect(await submissionsOf(client.id, person.token)).toHaveLength(1);
  });

  it('a teammate holding questionnaire:read and record:write at the client, and a client person who only reads, are refused a submit, and nothing is written', async () => {
    const client = await freshClient('Submit Teammate');
    const person = await clientPerson(client.id);
    await fill(client.id, READY_AT, person.actorId, 'Teammate');
    await grantAtClient(tia, client.id, 'questionnaire', 'read');
    await grantAtClient(tia, client.id, 'record', 'write');
    const reader = await clientPerson(client.id, ['read']);
    const before = await submissionsStored();
    for (const token of [tiaToken, reader.token]) {
      // oxlint-disable-next-line no-await-in-loop -- one caller after another
      const refused = await submit(client.id, { token });
      expect(outcome(refused)).toEqual({ status: 403, code: 'SCOPE_NOT_GRANTED' });
    }
    expect(await submissionsStored()).toBe(before);
  });

  it('an agent is refused a submit, under a delegation for that client or none, and nothing is written', async () => {
    const client = await freshClient('Submit Agent');
    const person = await clientPerson(client.id);
    await fill(client.id, READY_AT, person.actorId, 'Agent');
    const delegation = await voiceDelegation(client.id, 'voice_submit', ['read', 'write']);
    const before = await submissionsStored();
    for (const credential of [delegation, undefined]) {
      // oxlint-disable-next-line no-await-in-loop -- one route after another
      const refused = await asAgent('/questionnaire/submit', { clientId: client.id }, credential);
      expect(outcome(refused), String(credential)).toEqual({
        status: 403,
        code: 'DELEGATION_EXCLUDES_OPERATION',
      });
    }
    expect(await submissionsStored()).toBe(before);
  });

  it('the command line submits as the route does, and reads the submission back', async () => {
    const client = await freshClient('Submit Command Line');
    const person = await clientPerson(client.id);
    await fill(client.id, READY_AT - 1, person.actorId, 'Cli');
    const cli = cliAs(person.token);
    const short = await cli.run('questionnaire.submit', {
      operationId: randomUUID(),
      clientId: client.id,
    });
    expect([short.status, cliCode(short)]).toEqual([409, 'VOICE_NOT_READY']);

    await fill(client.id, READY_AT, person.actorId, 'Cli');
    const done = await cli.run('questionnaire.submit', {
      operationId: randomUUID(),
      clientId: client.id,
    });
    expect([done.status, cliCode(done)]).toEqual([200, 'ok']);
    const read = await cli.run('questionnaire.get', { clientId: client.id, snapshots: true });
    const submissions = (
      (read.body as Record<string, unknown>)['questionnaire'] as Record<string, unknown>
    )['submissions'] as readonly Record<string, unknown>[];
    expect(submissions).toHaveLength(1);
    expect(Object.keys(submissions[0]?.['answers'] as object)).toHaveLength(READY_AT);
  });
});
