// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: Brand voice record isolation: two businesses and two clients with one questionnaire:read grant each, plus a same-business wrong client, every answer changed twice: through questionnaire.get with its history, on the person route and the command line, no answer, earlier value, count or progress of another client is sent, and a client not reached answers as an id naming nothing.
/* eslint-disable max-lines-per-function -- one suite on one world, its cases in order */
//
// Brand voice record isolation, a security proof of what the client record reads: two
// businesses and two clients, one `questionnaire:read` grant each (a teammate at one client of
// alpha, a client person at one client of bravo), and a second client in alpha. Every client's
// answers were changed twice, each value a marker of its own. Through `questionnaire.get` with
// its history, over the person route and the shipped command line, each reader sees only their
// own client: no answer, earlier value, count or progress of another client is sent, and a
// client they do not reach answers exactly as an id that names nothing. Every name and answer
// is made up.

import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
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
import {
  LINE,
  answer,
  cliAs,
  cliCode,
  clientPerson,
  grantAtClient,
  said,
} from './brand-voice-world.ts';

useClientsWorld();

type Key = 'alpha' | 'bravo';

interface Held {
  readonly key: Key;
  readonly clientId: string;
  /** Each value the client's answer held, every one a marker of this client alone. */
  readonly markers: readonly string[];
}

interface Reader {
  readonly name: string;
  readonly key: Key;
  readonly token: string;
  readonly own: Held;
}

/** A client whose one answer was given, then changed twice, by its own client person. */
async function heldClient(key: Key, name: string): Promise<Held> {
  const token = key === 'alpha' ? harness.world.ada.token : harness.world.bea.token;
  const { id } = await freshClient(name, token, key);
  const writer = await clientPerson(id, ['read', 'write'], key);
  const markers = [1, 2, 3].map(
    (n) => `CANARY-record-${key}-${String(n)}-${randomUUID().slice(0, 8)}`,
  );
  for (const marker of markers) {
    // oxlint-disable-next-line no-await-in-loop -- one change after another, in order
    const saved = await answer(id, LINE, said(marker), { token: writer.token, key });
    expect(outcome(saved), `${name}: ${marker}`).toEqual({ status: 200, code: 'ok' });
  }
  return { key, clientId: id, markers };
}

const read = async (clientId: string, reader: Pick<Reader, 'token' | 'key'>) =>
  await as('/questionnaire/get', { clientId, history: true }, reader.token, reader.key);

describe.skipIf(serverUrl === undefined)('brand-voice record isolation', () => {
  let alphaOne: Held;
  let alphaTwo: Held;
  let bravoOne: Held;
  let teammate: Reader;
  let bravoReader: Reader;

  beforeAll(async () => {
    if (serverUrl === undefined) return;
    alphaOne = await heldClient('alpha', 'Record Iso Alpha One');
    alphaTwo = await heldClient('alpha', 'Record Iso Alpha Two');
    bravoOne = await heldClient('bravo', 'Record Iso Bravo');
    await grantAtClient(tia, alphaOne.clientId, 'questionnaire', 'read');
    teammate = { name: 'alpha teammate', key: 'alpha', token: tiaToken, own: alphaOne };
    const person = await clientPerson(bravoOne.clientId, ['read'], 'bravo');
    bravoReader = { name: 'bravo client person', key: 'bravo', token: person.token, own: bravoOne };
  }, 180_000);

  const everyone = (): readonly Held[] => [alphaOne, alphaTwo, bravoOne];

  it('each reader reads their own client with its history, and nothing of any other client', async () => {
    for (const reader of [teammate, bravoReader]) {
      // oxlint-disable-next-line no-await-in-loop -- one reader after another
      const own = await read(reader.own.clientId, reader);
      expect(outcome(own), reader.name).toEqual({ status: 200, code: 'ok' });
      for (const marker of reader.own.markers) expect(own.text, reader.name).toContain(marker);
      for (const other of everyone().filter((one) => one !== reader.own)) {
        expect(own.text, reader.name).not.toContain(other.clientId);
        for (const marker of other.markers) expect(own.text, reader.name).not.toContain(marker);
      }
    }
  });

  /** Each reader against a client they do not reach, by the route of the client's business and their own. */
  const crossings = (): readonly (readonly [string, Reader, Held, Key])[] => [
    ['alpha teammate, the other alpha client', teammate, alphaTwo, 'alpha'],
    ['alpha teammate, the bravo client by alpha', teammate, bravoOne, 'alpha'],
    ['alpha teammate, the bravo client by bravo', teammate, bravoOne, 'bravo'],
    ['bravo client person, an alpha client by bravo', bravoReader, alphaOne, 'bravo'],
    ['bravo client person, an alpha client by alpha', bravoReader, alphaOne, 'alpha'],
  ];

  it('a client the reader does not reach sends no answer, earlier value, count or progress, and is refused as an id naming nothing', async () => {
    for (const [name, reader, target, route] of crossings()) {
      const caller = { token: reader.token, key: route };
      // oxlint-disable-next-line no-await-in-loop -- one crossing after another
      const foreign = await read(target.clientId, caller);
      const fake = randomUUID();
      // oxlint-disable-next-line no-await-in-loop -- its twin with a fabricated id
      const nothing = await read(fake, caller);
      expect(foreign.status, name).toBeGreaterThanOrEqual(400);
      expect(foreign.text.replaceAll(target.clientId, 'ID'), name).toBe(
        nothing.text.replaceAll(fake, 'ID'),
      );
      for (const word of ['questionnaire', 'progress', 'history', 'answers', 'submissions']) {
        expect(Object.keys(foreign.body), name).not.toContain(word);
      }
      for (const marker of target.markers) expect(foreign.text, name).not.toContain(marker);
    }
  });

  it('the command line answers each crossing as the person route does, with nothing of the other client', async () => {
    for (const [name, reader, target, route] of crossings()) {
      // oxlint-disable-next-line no-await-in-loop -- one crossing after another
      const routed = await read(target.clientId, { token: reader.token, key: route });
      // oxlint-disable-next-line no-await-in-loop -- the shipped command line, the same caller
      const cli = await cliAs(reader.token, route).run('questionnaire.get', {
        clientId: target.clientId,
        history: true,
      });
      expect([cli.status, cliCode(cli)], name).toEqual([routed.status, routed.code]);
      const text = JSON.stringify(cli.body);
      for (const marker of target.markers) expect(text, name).not.toContain(marker);
    }
  });

  it("the history read for one client never reaches another's changes, even with the same question answered in both", async () => {
    const own = await read(alphaOne.clientId, teammate);
    const history = (own.body['questionnaire'] as Record<string, unknown>)['history'] as Record<
      string,
      readonly Readonly<Record<string, unknown>>[]
    >;
    const shown = (history[LINE] ?? []).map((change) => (change['to'] as { main: string }).main);
    expect(shown).toEqual(alphaOne.markers.toReversed());
  });
});
