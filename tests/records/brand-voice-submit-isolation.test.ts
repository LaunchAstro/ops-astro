// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: brand-voice submit isolation: two businesses and two clients with one grant each, plus a same-business wrong client: through questionnaire.submit and questionnaire.get, on the route and the command line, no submission or snapshot of another is read, counted or written.
/* eslint-disable max-lines-per-function -- one suite on one world, its cases in order */
//
// Brand voice submit isolation, a security proof: two businesses and two clients, a client
// person at each holding the questionnaire keys at their own client only, and a second client
// in the first business, each with a submission of its own. Through `questionnaire.submit` and
// `questionnaire.get`, over the person route and through the shipped command line, no person
// reads, counts or writes a submission of another business's client or of the other client in
// their own business. A foreign client is answered exactly as an id that names nothing. Every
// name and answer is made up.

import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { serverUrl } from '../acceptance/world.ts';
import { harness, outcome, useClientsWorld } from '../authority/c32-clients-world.ts';
import { freshClient } from './client-record-world.ts';
import {
  cliAs,
  cliCode,
  clientPerson,
  questionnaire,
  type ClientPerson,
} from './brand-voice-world.ts';
import {
  READY_AT,
  fill,
  submissionCount,
  submissionsOf,
  submissionsStored,
  submit,
} from './brand-voice-submit-world.ts';

useClientsWorld();

interface Side {
  readonly key: 'alpha' | 'bravo';
  readonly clientId: string;
  readonly person: ClientPerson;
  readonly canary: string;
  readonly submissionId: string;
}

async function side(key: 'alpha' | 'bravo', name: string): Promise<Side> {
  const token = key === 'alpha' ? harness.world.ada.token : harness.world.bea.token;
  const { id } = await freshClient(name, token, key);
  const person = await clientPerson(id, ['read', 'write'], key);
  const canary = `CANARY-submit-${key}-${randomUUID().slice(0, 8)}`;
  await fill(id, READY_AT, person.actorId, canary, key);
  const submitted = await submit(id, { token: person.token, key });
  expect(outcome(submitted), `${name}'s submit`).toEqual({ status: 200, code: 'ok' });
  const detail = (submitted.body['detail'] ?? {}) as Record<string, unknown>;
  return { key, clientId: id, person, canary, submissionId: String(detail['submissionId']) };
}

describe.skipIf(serverUrl === undefined)('brand-voice submit isolation', () => {
  let a: Side;
  let a2: Side;
  let b: Side;

  beforeAll(async () => {
    if (serverUrl === undefined) return;
    a = await side('alpha', 'Submit Iso Alpha One');
    a2 = await side('alpha', 'Submit Iso Alpha Two');
    b = await side('bravo', 'Submit Iso Bravo');
  }, 180_000);

  /** Each caller and the client of another business, then of another client in its own. */
  const crossings = (): readonly (readonly [string, Side, Side])[] => [
    ['alpha person, bravo client', a, b],
    ['bravo person, alpha client', b, a],
    ['alpha person, the other alpha client', a, a2],
    ['other alpha person, the first alpha client', a2, a],
  ];

  it('each person reads only their own submission and its snapshot: no other is read, listed or counted', async () => {
    for (const [mine, others] of [
      [a, [a2, b]],
      [a2, [a, b]],
      [b, [a, a2]],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- one person after another
      const listed = await submissionsOf(mine.clientId, mine.person.token, mine.key, true);
      expect(listed.map((one) => one['submissionId'])).toEqual([mine.submissionId]);
      const text = JSON.stringify(listed);
      expect(text).toContain(mine.canary);
      for (const other of others) {
        expect(text).not.toContain(other.canary);
        expect(text).not.toContain(other.submissionId);
        expect(text).not.toContain(other.clientId);
      }
    }
  });

  it("another client's submissions answer NOT_FOUND, exactly as an id naming nothing, on the person route and the command line", async () => {
    for (const [name, caller, target] of crossings()) {
      // oxlint-disable-next-line no-await-in-loop -- one crossing after another
      const foreign = await questionnaire(target.clientId, caller.person.token, caller.key);
      const fake = randomUUID();
      // oxlint-disable-next-line no-await-in-loop -- its twin with a fabricated id
      const nothing = await questionnaire(fake, caller.person.token, caller.key);
      expect(outcome(foreign), name).toEqual({ status: 404, code: 'NOT_FOUND' });
      expect(foreign.text.replaceAll(target.clientId, 'ID'), name).toBe(
        nothing.text.replaceAll(fake, 'ID'),
      );
      // oxlint-disable-next-line no-await-in-loop -- the command line, asking for snapshots
      const cli = await cliAs(caller.person.token, caller.key).run('questionnaire.get', {
        clientId: target.clientId,
        snapshots: true,
      });
      expect([cli.status, cliCode(cli)], name).toEqual([404, 'NOT_FOUND']);
      const text = `${foreign.text}${JSON.stringify(cli.body)}`;
      expect(text, name).not.toContain(target.canary);
      expect(text, name).not.toContain(target.submissionId);
    }
  });

  it('a submit for another client is refused as an id naming nothing is, on the person route and the command line, and no submission is written', async () => {
    const before = await submissionsStored();
    for (const [name, caller, target] of crossings()) {
      const options = { token: caller.person.token, key: caller.key };
      // oxlint-disable-next-line no-await-in-loop -- one crossing after another
      const foreign = await submit(target.clientId, options);
      const fake = randomUUID();
      // oxlint-disable-next-line no-await-in-loop -- its twin with a fabricated id
      const nothing = await submit(fake, options);
      expect(foreign.status, name).toBeGreaterThanOrEqual(400);
      expect(foreign.text.replaceAll(target.clientId, 'ID'), name).toBe(
        nothing.text.replaceAll(fake, 'ID'),
      );
      expect(foreign.text, name).not.toContain(target.canary);
      // oxlint-disable-next-line no-await-in-loop -- the command line, the same caller
      const cli = await cliAs(caller.person.token, caller.key).run('questionnaire.submit', {
        operationId: randomUUID(),
        clientId: target.clientId,
      });
      expect([cli.status, cliCode(cli)], name).toEqual([foreign.status, foreign.code]);
    }
    expect(await submissionsStored()).toBe(before);
    for (const one of [a, a2, b]) {
      // oxlint-disable-next-line no-await-in-loop -- each client keeps its one submission
      expect(await submissionCount(one.clientId)).toBe(1);
    }
  });

  it("a person of one business is not a person of the other: the other business's route refuses a submit and a read alike", async () => {
    const before = await submissionsStored();
    const read = await questionnaire(b.clientId, a.person.token, 'bravo');
    const write = await submit(b.clientId, { token: a.person.token, key: 'bravo' });
    for (const refused of [read, write]) {
      expect(refused.status).toBeGreaterThanOrEqual(400);
      expect(refused.text).not.toContain(b.canary);
      expect(refused.text).not.toContain(b.submissionId);
    }
    expect(outcome(write)).toEqual(outcome(read));
    expect(await submissionsStored()).toBe(before);
  });
});
