// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: The brand voice answers as the client record reads them: questionnaire.get with history answers each held answer's earlier values from the field change history, newest first, with who and when; no history unless asked, and never on the agent path; a teammate without questionnaire:read at that client is refused, history or not.
/* eslint-disable max-lines-per-function -- one suite on one world, its cases in order */
//
// A client's brand voice answers as the client record reads them: `questionnaire.get` with
// `history: true` answers, for each held answer, its earlier values from the engine's field
// change history, newest first, each with who made it and when. Without the flag the answer
// carries no history, and an agent's read never does. A teammate without `questionnaire:read` at
// that client is refused the read, history or not. Every name and answer is made up.

import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { connect } from '../../packages/core-records/src/tenancy/database.ts';
import { saveVoiceAnswer } from '../../packages/core-records/src/voice/stores.ts';
import { serverUrl } from '../acceptance/world.ts';
import {
  as,
  harness,
  outcome,
  tia,
  tiaToken,
  useClientsWorld,
} from '../authority/c32-clients-world.ts';
import { freshClient } from './client-record-world.ts';
import { assessProvider, bindProvider, permitClient } from './agent-client-provider-world.ts';
import {
  LINE,
  PICK,
  VERSION,
  PICK_OPTION,
  answer,
  asAgent,
  cliAs,
  cliCode,
  clientPerson,
  grantAtClient,
  said,
  voiceDelegation,
} from './brand-voice-world.ts';

useClientsWorld();

const OK = { status: 200, code: 'ok' };

/** `questionnaire.get` over the person route, asking for each answer's history. */
const withHistory = async (clientId: string, token: string = harness.world.ada.token) =>
  await as('/questionnaire/get', { clientId, history: true }, token, 'alpha');

type Change = Readonly<Record<string, unknown>>;

const historyIn = (read: { readonly body: Record<string, unknown> }) =>
  (read.body['questionnaire'] as Record<string, unknown>)['history'] as
    Readonly<Record<string, readonly Change[]>> | undefined;

describe.skipIf(serverUrl === undefined)('the brand voice answers on the client record', () => {
  it('an answer changed twice reads back both changes and its first value, newest first, each with who and when', async () => {
    const client = await freshClient('Voice History');
    const person = await clientPerson(client.id);
    const said3 = ['Harbour One', 'Harbour Two', 'Harbour Three'];
    for (const words of said3) {
      // oxlint-disable-next-line no-await-in-loop -- one change after another, in order
      expect(outcome(await answer(client.id, LINE, said(words), { token: person.token }))).toEqual(
        OK,
      );
    }
    // The same value again changes nothing, so it adds no history.
    await answer(client.id, LINE, said('Harbour Three'), { token: person.token });
    const read = await withHistory(client.id);
    expect(outcome(read)).toEqual(OK);
    const changes = historyIn(read)?.[LINE] ?? [];
    expect(changes.map((change) => [change['from'], change['to']])).toEqual([
      [said('Harbour Two'), said('Harbour Three')],
      [said('Harbour One'), said('Harbour Two')],
      [null, said('Harbour One')],
    ]);
    const [subject] = await harness.world.db.admin.execute<{ readonly name: string }>(
      'select display_name as name from public.people where id = $1',
      [person.personId],
    );
    for (const change of changes) {
      expect(change['by']).toBe(subject?.name);
      expect(change['byKind']).toBe('person');
      expect(Number.isNaN(Date.parse(String(change['at'])))).toBe(false);
    }
    const times = changes.map((change) => Date.parse(String(change['at'])));
    expect(times).toEqual(times.toSorted((x, y) => y - x));
  });

  it('two saves of one question, the later-begun committing first, read back newest by save order, not by start time', async () => {
    const client = await freshClient('Voice History Order');
    const person = await clientPerson(client.id);
    const { world } = harness;
    const saving = (
      tx: Parameters<Parameters<typeof world.db.app.withBusiness>[1]>[0],
      main: string,
    ) =>
      saveVoiceAnswer(tx, {
        clientId: client.id,
        version: VERSION,
        questionCode: LINE,
        value: said(main),
        actorId: person.actorId,
        operationId: randomUUID(),
      });
    const first = connect(world.db.appUrl, { source: 'history-order-first' });
    const second = connect(world.db.appUrl, { source: 'history-order-second' });
    try {
      // The first save's transaction begins (its start time fixed), then waits while the second
      // begins later, saves and commits; the first saves last, so it is the newest change.
      await first.withBusiness(world.alpha, async (tx) => {
        await tx.query('select now()');
        await new Promise<void>((resolve) => {
          setTimeout(resolve, 50);
        });
        await second.withBusiness(world.alpha, async (other) => {
          expect((await saving(other, 'Saved Second Begun')).ok).toBe(true);
        });
        expect((await saving(tx, 'Saved Last')).ok).toBe(true);
      });
    } finally {
      await first.close();
      await second.close();
    }
    const read = await withHistory(client.id);
    const held = (read.body['questionnaire'] as Record<string, unknown>)['answers'] as Record<
      string,
      unknown
    >;
    const changes = historyIn(read)?.[LINE] ?? [];
    expect(held[LINE]).toEqual(said('Saved Last'));
    expect(changes.map((change) => change['to'])).toEqual([
      said('Saved Last'),
      said('Saved Second Begun'),
    ]);
    expect(changes[0]?.['from']).toEqual(changes[1]?.['to']);
  });

  it('only answered questions carry history, and the version field is never one of them', async () => {
    const client = await freshClient('Voice History Keys');
    const person = await clientPerson(client.id);
    await answer(client.id, PICK, said(PICK_OPTION), { token: person.token });
    const history = historyIn(await withHistory(client.id)) ?? {};
    expect(Object.keys(history)).toEqual([PICK]);
  });

  it('a client with no answers reads an empty history', async () => {
    const client = await freshClient('Voice History Empty');
    const read = await withHistory(client.id);
    expect(outcome(read)).toEqual(OK);
    expect(historyIn(read)).toEqual({});
  });

  it('the read carries history only when asked, on the person route and the command line', async () => {
    const client = await freshClient('Voice History Unasked');
    const person = await clientPerson(client.id);
    await answer(client.id, LINE, said('Unasked Words'), { token: person.token });
    const plain = await as('/questionnaire/get', { clientId: client.id }, harness.world.ada.token);
    expect(outcome(plain)).toEqual(OK);
    expect(historyIn(plain)).toBeUndefined();
    const cli = cliAs(harness.world.ada.token);
    const cliHistory = async (operands: Record<string, unknown>) => {
      const read = await cli.run('questionnaire.get', { clientId: client.id, ...operands });
      expect(cliCode(read)).toBe('ok');
      const held = (read.body as Record<string, unknown>)['questionnaire'] as Record<
        string,
        unknown
      >;
      return held['history'] as Record<string, unknown> | undefined;
    };
    expect(await cliHistory({})).toBeUndefined();
    expect(Object.keys((await cliHistory({ history: true })) ?? {})).toEqual([LINE]);
  });

  it('a history flag that is not true or false is refused, naming it', async () => {
    const client = await freshClient('Voice History Flag');
    const read = await as(
      '/questionnaire/get',
      { clientId: client.id, history: 'yes' },
      harness.world.ada.token,
    );
    expect(read.status).toBe(422);
    expect(read.body['names']).toEqual(['history']);
  });

  it('a teammate without questionnaire:read at that client is refused the read, history or not, and sees no answer', async () => {
    const client = await freshClient('Voice History Refused');
    const person = await clientPerson(client.id);
    const marker = `CANARY-history-${randomUUID().slice(0, 8)}`;
    await answer(client.id, LINE, said(marker), { token: person.token });
    // A grant to read the client's record is not a grant to read its brand voice.
    await grantAtClient(tia, client.id, 'record', 'read');
    const refused = await as(
      '/questionnaire/get',
      { clientId: client.id, history: true },
      tiaToken,
    );
    expect(outcome(refused)).toEqual({ status: 403, code: 'SCOPE_NOT_GRANTED' });
    expect(refused.text).not.toContain(marker);
    // Holding the key at another client: this one answers as an id naming nothing.
    const other = await freshClient('Voice History Other');
    await grantAtClient(tia, other.id, 'questionnaire', 'read');
    const elsewhere = await withHistory(client.id, tiaToken);
    const fake = randomUUID();
    const nothing = await withHistory(fake, tiaToken);
    expect(outcome(elsewhere)).toEqual({ status: 404, code: 'NOT_FOUND' });
    expect(elsewhere.text.replaceAll(client.id, 'ID')).toBe(nothing.text.replaceAll(fake, 'ID'));
    expect(elsewhere.text).not.toContain(marker);
  });

  it("an agent's read inside its delegation carries the answers and never a history", async () => {
    const client = await freshClient('Voice History Agent');
    // #2954: an agent reads a client's answers only on its operator-set provider, which the client allows.
    await bindProvider('claude');
    await assessProvider('claude');
    await permitClient(client.id);
    const person = await clientPerson(client.id);
    await answer(client.id, LINE, said('Agent Seen'), { token: person.token });
    const delegation = await voiceDelegation(client.id, 'voice_history');
    const read = await asAgent(
      '/questionnaire/get',
      { clientId: client.id, history: true },
      delegation,
    );
    expect(outcome(read)).toEqual(OK);
    const detail = (read.body['detail'] ?? {}) as Record<string, unknown>;
    const held = detail['questionnaire'] as Record<string, unknown>;
    expect((held['answers'] as Record<string, unknown>)[LINE]).toEqual(said('Agent Seen'));
    expect(held['history']).toBeUndefined();
  });
});
