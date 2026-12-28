// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: Brand voice import isolation: two businesses and two clients; an import never reaches the other business's client and is refused as an id naming nothing; a client person and a teammate never import; a planted marker in the file never reaches the receipt, a refusal, the audit chain or the console.
/* eslint-disable max-lines-per-function -- one suite on one world, its cases in order */
//
// Brand voice import isolation, a security proof: two businesses, two clients in the first and
// one in the second, each owner importing its own business's file. An import never reaches a
// client of the other business: that space is refused exactly as an id naming nothing, and
// neither business's other client changes. A client person and a teammate of the same
// business never import onto any client. A planted marker in every answer, note, unmapped
// answer and question text, and in a malformed space code and submission time, never reaches
// the command line's output, a refusal, the audit chain or the console. Every name and answer is made up.

import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { consoleLine } from '../support/console-text.ts';
import { serverUrl } from '../acceptance/world.ts';
import { as, harness, outcome, tiaToken, useClientsWorld } from '../authority/c32-clients-world.ts';
import { freshClient } from './client-record-world.ts';
import { answersOf, clientPerson } from './brand-voice-world.ts';
import {
  bravoOwnerCopies,
  exportFile,
  importFile,
  importSpace,
  importStored,
  removeExports,
  space,
  type ExportSpace,
} from './brand-voice-import-world.ts';

useClientsWorld();
afterEach(removeExports);

const CANARY = `CANARY-voice-import-${randomUUID().slice(0, 8)}`;

/** A space whose every text carries the canary. */
const planted = (clientId: string): ExportSpace =>
  space(clientId, CANARY, {
    unmapped: [{ code: `old_${CANARY}`, question: `Q ${CANARY}`, answer: `A ${CANARY}` }],
  });

/** A space keyed by a code that names no question, the code carrying the canary. */
const oddKey = (clientId: string): ExportSpace => ({
  ...planted(clientId),
  answers: { [`q_${CANARY}`]: { main: 'made-up', followup: '', note: '' } },
});

/** A space carrying a field the format does not name, its text the canary. */
const extraField = (clientId: string): ExportSpace =>
  Object.assign({}, planted(clientId), {
    createdAt: { main: CANARY, followup: '', note: '' },
  });

/** The audit rows the import wrote, as text for a search. */
const auditText = async (): Promise<string> =>
  JSON.stringify(
    await harness.world.db.admin.execute(
      "select a.* from public.audit_events a where a.command = 'questionnaire.import'",
    ),
  );

describe.skipIf(serverUrl === undefined)('brand-voice import isolation', () => {
  it("an owner's import never reaches the other business's client: refused exactly as an id naming nothing, both businesses' other clients unchanged", async () => {
    await bravoOwnerCopies();
    const a1 = await freshClient('Import Iso Alpha One');
    const a2 = await freshClient('Import Iso Alpha Two');
    const b = await freshClient('Import Iso Bravo', harness.world.bea.token, 'bravo');

    for (const [name, token, key, target] of [
      ['alpha owner, bravo client', harness.world.ada.token, 'alpha', b.id],
      ['bravo owner, alpha client', harness.world.bea.token, 'bravo', a1.id],
    ] as const) {
      const fake = randomUUID();
      // oxlint-disable-next-line no-await-in-loop -- the foreign client, then its twin
      const foreign = await importSpace(space(target, 'Iso'), { token, key, apply: true });
      // oxlint-disable-next-line no-await-in-loop -- an id naming nothing
      const nothing = await importSpace(space(fake, 'Iso'), { token, key, apply: true });
      expect(outcome(foreign), name).toEqual({ status: 404, code: 'NOT_FOUND' });
      expect(foreign.text.replaceAll(target, 'ID'), name).toBe(nothing.text.replaceAll(fake, 'ID'));
    }
    for (const [clientId, token, key] of [
      [a1.id, harness.world.ada.token, 'alpha'],
      [a2.id, harness.world.ada.token, 'alpha'],
      [b.id, harness.world.bea.token, 'bravo'],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- each client is untouched
      expect((await answersOf(clientId, token, key))['answers']).toEqual({});
    }

    const alpha = await importFile(exportFile([space(a1.id, 'AlphaOwn')]), true);
    const bravo = await importFile(
      exportFile([space(b.id, 'BravoOwn')]),
      true,
      harness.world.bea.token,
      'bravo',
    );
    expect([alpha.exit, bravo.exit]).toEqual([0, 0]);
    expect((await answersOf(a2.id))['answers']).toEqual({});
    expect(JSON.stringify(await answersOf(a1.id))).not.toContain('BravoOwn');
    expect(JSON.stringify(await answersOf(b.id, harness.world.bea.token, 'bravo'))).not.toContain(
      'AlphaOwn',
    );
  });

  it('a client person, even of the client named, and a teammate of the same business never import', async () => {
    const client = await freshClient('Import Iso Person');
    const person = await clientPerson(client.id);
    const before = await importStored();
    for (const token of [person.token, tiaToken]) {
      // oxlint-disable-next-line no-await-in-loop -- one caller after another
      const refused = await importSpace(space(client.id, 'Person'), { token, apply: true });
      expect(outcome(refused)).toEqual({ status: 403, code: 'SCOPE_NOT_GRANTED' });
    }
    expect(await importStored()).toEqual(before);
  });

  it("the file's content never reaches the receipt, a refusal, the audit chain or the console", async () => {
    const good = await freshClient('Import Canary');
    const archived = await freshClient('Import Canary Archived');
    const foreign = await freshClient('Import Canary Bravo', harness.world.bea.token, 'bravo');
    const odd = await freshClient('Import Canary Odd Key');
    await as('/client/archive', { operationId: randomUUID(), clientId: archived.id });

    const logged: string[] = [];
    const capture = (...parts: unknown[]) => void logged.push(consoleLine(...parts));
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation(capture),
    );
    let said: string;
    try {
      const bad = planted(good.id);
      const answers = [
        await importSpace(planted(foreign.id), { apply: true }),
        await importSpace(planted(archived.id), { apply: true }),
        await importSpace({ ...bad, spaceCode: `${CANARY} space` }, { apply: true }),
        await importSpace({ ...bad, submittedAt: CANARY }, { apply: true }),
        await importSpace({ ...bad, unmapped: CANARY }, { apply: true }),
        await importSpace(planted(good.id), { token: tiaToken, apply: true }),
        await importSpace(oddKey(odd.id), { apply: true }),
        await importSpace(extraField(odd.id), { apply: true }),
      ];
      const file = [extraField(good.id), planted(foreign.id), oddKey(odd.id)];
      const dry = await importFile(exportFile(file), false);
      const wet = await importFile(exportFile(file), true);
      const broken = exportFile([]);
      writeFileSync(broken, `{"format": "${CANARY}`);
      const unreadable = await importFile(broken, true).catch((cause: unknown) => ({
        exit: 2,
        receipt: { error: String((cause as Error).message) },
      }));
      said = [
        ...answers.map((one) => one.text),
        JSON.stringify(dry),
        JSON.stringify(wet),
        JSON.stringify(unreadable),
      ].join('\n');
      expect(wet.receipt.copied.map((one) => one.clientId)).toEqual([good.id]);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
    expect(said).not.toContain(CANARY);
    expect(logged.join('\n')).not.toContain(CANARY);
    expect(await auditText()).not.toContain(CANARY);
    expect(JSON.stringify(await answersOf(good.id))).toContain(CANARY);
  });
});
