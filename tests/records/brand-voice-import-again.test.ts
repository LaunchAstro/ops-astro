// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: A voice app export sent again: a second apply lists each space as copied earlier, exit 0; an answer lost after the server copied a space, then the file sent again, writes nothing twice, lists that space as copied earlier and still skips a client answered in Ops Astro; a copy stays copied after its answers change, and another person's answer under an import's operation id never makes a client read as copied.
/* eslint-disable max-lines-per-function -- one suite on one world, its cases in order */
//
// A voice app export sent again. A client an earlier run copied is told apart from a client who
// answered in Ops Astro: the server refuses the first `VOICE_ALREADY_COPIED` and the second
// `VOICE_ALREADY_ANSWERED`, and the command line lists the first as copied earlier, never as
// skipped, leaving the exit as it was. So a file sent again after an answer was lost on the way
// back, once the server had copied that space, writes nothing twice and reads true. A copy stays
// copied after its answers change; another person's answer under the operation id an import used
// never makes a client read as copied. Every name and answer is made up.

import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { serverUrl } from '../acceptance/world.ts';
import { outcome, useClientsWorld } from '../authority/c32-clients-world.ts';
import { freshClient } from './client-record-world.ts';
import { LINE, answer, answersOf, clientPerson, said } from './brand-voice-world.ts';
import {
  exportFile,
  importFile,
  importFileLosing,
  importSpace,
  importStored,
  removeExports,
  space,
} from './brand-voice-import-world.ts';

useClientsWorld();
afterEach(removeExports);

const OK = { status: 200, code: 'ok' };

describe.skipIf(serverUrl === undefined)('a voice app export sent again', () => {
  it('a second --apply copies nothing and lists each space as copied by an earlier run, not skipped', async () => {
    const [one, two] = await Promise.all(
      ['Import Twice One', 'Import Twice Two'].map(async (name) => await freshClient(name)),
    );
    const spaces = [space(String(one?.id), 'Twice'), space(String(two?.id), 'Twice')];
    const path = exportFile(spaces);
    expect((await importFile(path, true)).exit).toBe(0);
    const before = await importStored();

    const again = await importFile(path, true);
    expect(await importStored()).toEqual(before);
    expect(again.exit).toBe(0);
    expect(again.receipt.copied).toEqual([]);
    expect(again.receipt.skipped).toEqual([]);
    expect(again.receipt.copiedEarlier).toEqual(
      spaces.map((each) => ({ clientId: each.clientId, spaceCode: each.spaceCode })),
    );
    expect(again.receipt.totals).toMatchObject({ copied: 0, skipped: 0, copiedEarlier: 2 });
  });

  it('an answer lost after the server copied a space: sending the file again writes nothing twice, lists that space as copied by an earlier run, and still skips a client who answered in Ops Astro', async () => {
    const [lost, heard, own] = await Promise.all(
      ['Import Lost', 'Import Heard', 'Import Own Words'].map(
        async (name) => await freshClient(name),
      ),
    );
    const person = await clientPerson(String(own?.id));
    expect(
      outcome(await answer(own?.id, LINE, said('Own words'), { token: person.token })),
    ).toEqual(OK);
    // A space with no submission and no unmapped answer leaves no copy mark of its own.
    const spaces = [
      space(String(lost?.id), 'Lost'),
      space(String(heard?.id), 'Heard', { submittedAt: null }),
      space(String(own?.id), 'Own'),
    ];
    const path = exportFile(spaces);

    const first = await importFileLosing(path, true, String(lost?.id));
    expect(first.receipt.skipped.map((each) => [each.clientId, each.code])).toEqual([
      [lost?.id, 'NO_ANSWER'],
      [own?.id, 'VOICE_ALREADY_ANSWERED'],
    ]);
    expect(first.receipt.copied.map((each) => each.clientId)).toEqual([heard?.id]);
    const before = await importStored();

    const resent = await importFile(path, true);
    expect(await importStored()).toEqual(before);
    expect(resent.receipt.copiedEarlier).toEqual(
      spaces.slice(0, 2).map((each) => ({ clientId: each.clientId, spaceCode: each.spaceCode })),
    );
    expect(resent.receipt.skipped.map((each) => [each.clientId, each.code])).toEqual([
      [own?.id, 'VOICE_ALREADY_ANSWERED'],
    ]);
    expect(resent.receipt.copied).toEqual([]);
    expect(resent.exit).toBe(1);
    expect((await answersOf(String(own?.id)))['answers']).toEqual({ [LINE]: said('Own words') });
  });

  it('a copied client whose answers then changed in Ops Astro is still copied by an earlier run, and an answer under the operation id an import used, by someone else, never makes a client read as copied', async () => {
    const copied = await freshClient('Import Then Changed');
    const answered = await freshClient('Import Same Id');
    const operationId = randomUUID();
    expect(
      outcome(await importSpace(space(copied.id, 'Changed'), { apply: true, operationId })),
    ).toEqual(OK);
    expect(outcome(await answer(copied.id, LINE, said('Changed since')))).toEqual(OK);
    const person = await clientPerson(answered.id);
    expect(
      outcome(await answer(answered.id, LINE, said('Mine'), { token: person.token, operationId })),
    ).toEqual(OK);

    const again = await importSpace(space(copied.id, 'Changed'), { apply: true });
    expect(outcome(again)).toEqual({ status: 409, code: 'VOICE_ALREADY_COPIED' });
    expect(String(again.body['fixes'])).toMatch(/earlier/u);
    const late = await importSpace(space(answered.id, 'Same Id'), { apply: true });
    expect(outcome(late)).toEqual({ status: 409, code: 'VOICE_ALREADY_ANSWERED' });
  });
});
