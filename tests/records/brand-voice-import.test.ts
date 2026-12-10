// SPDX-License-Identifier: AGPL-3.0-only
/* eslint-disable max-lines-per-function -- one suite on one world, its cases in order */
//
// Copying the voice app's answers onto Ops Astro clients. The shipped command line reads a
// made-up export file, never writes it, and sends each space as one `questionnaire.import`; a
// dry run is the default and writes nothing, `--apply` writes each space's answers, its
// unmapped answers (kept read only on the brand voice record) and its latest submission marked
// as copied from the voice app. The receipt counts what was copied, what had no question and
// what was skipped and why. A client of another business, an id naming nothing, an archived
// client and a client that already has answers are each refused by name, and the rest still
// copies. A client an earlier run copied is told apart from one answered here: a file sent again,
// after an answer was lost on the way back, lists that space as copied earlier, never skipped.
// Only a person holding `questionnaire:manage` business-wide imports; a teammate without it, a
// client person and an agent never do. Every name and answer is made up.

import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { serverUrl } from '../acceptance/world.ts';
import {
  as,
  harness,
  member,
  outcome,
  tia,
  tiaToken,
  useClientsWorld,
} from '../authority/c32-clients-world.ts';
import { grantTo } from '../commands/fixture.ts';
import { freshClient } from './client-record-world.ts';
import {
  LINE,
  answer,
  answersOf,
  clientPerson,
  grantAtClient,
  said,
  voiceCounts,
  voiceDelegation,
} from './brand-voice-world.ts';
import { submissionsOf } from './brand-voice-submit-world.ts';
import {
  V4,
  digestOf,
  exportFile,
  importAsAgent,
  importFile,
  importFileLosing,
  importSpace,
  importKept,
  importStored,
  removeExports,
  space,
} from './brand-voice-import-world.ts';

useClientsWorld();
afterEach(removeExports);

const OK = { status: 200, code: 'ok' };

describe.skipIf(serverUrl === undefined)("copying the voice app's answers onto clients", () => {
  it('three spaces (v5, v4 mapped, one with unmapped answers) copy: questionnaire.get shows the answers, the unmapped answers and the copied submission, and the receipt counts match the file', async () => {
    const [one, two, three] = await Promise.all(
      ['Import Five', 'Import Four', 'Import Unmapped'].map(
        async (name) => await freshClient(name),
      ),
    );
    const spaces = [
      space(String(one?.id), 'Five', { count: 7 }),
      space(String(two?.id), 'Four', { version: V4, count: 4, submittedAt: null }),
      space(String(three?.id), 'Unmapped', {
        count: 3,
        referenceCount: 2,
        unmapped: [
          { code: 'old_tagline', question: 'Your old tagline', answer: 'Made-up tagline' },
          { code: 'old_colour', question: 'A colour', answer: 'Teal' },
        ],
      }),
    ];
    const path = exportFile(spaces);

    const copied = await importFile(path, true);
    expect(copied.receipt.skipped).toEqual([]);
    expect(copied.exit).toBe(0);
    expect(copied.receipt.applied).toBe(true);
    expect(copied.receipt.totals).toEqual({
      spaces: 3,
      copied: 3,
      answers: spaces.reduce((sum, each) => sum + Object.keys(each.answers).length, 0),
      unmapped: 2,
      submissions: 2,
      skipped: 0,
      copiedEarlier: 0,
    });
    expect(copied.receipt.copied.map((each) => [each.clientId, each.spaceCode])).toEqual(
      spaces.map((each) => [each.clientId, each.spaceCode]),
    );
    expect(copied.receipt.copied.map((each) => each.referenceCount)).toEqual([0, 0, 2]);

    for (const each of spaces) {
      // oxlint-disable-next-line no-await-in-loop -- one client after another
      const read = await answersOf(each.clientId);
      expect(read['answers']).toEqual(each.answers);
      expect(read['unmapped']).toEqual(each.unmapped);
      // oxlint-disable-next-line no-await-in-loop -- and its submissions, with their snapshots
      const submissions = await submissionsOf(
        each.clientId,
        harness.world.ada.token,
        'alpha',
        true,
      );
      if (each.submittedAt === null) {
        expect(submissions).toEqual([]);
        continue;
      }
      expect(submissions).toHaveLength(1);
      expect(submissions[0]).toMatchObject({ copiedFrom: 'voice_app', answers: each.answers });
      expect(Date.parse(String(submissions[0]?.['submittedAt']))).toBe(
        Date.parse(each.submittedAt),
      );
      expect(Date.parse(String(submissions[0]?.['copiedAt']))).toBeGreaterThan(
        Date.parse(each.submittedAt),
      );
    }
  });

  it("the export file's SHA-256 digest is the same before and after --apply and after a dry run", async () => {
    const client = await freshClient('Import Digest');
    const path = exportFile([space(client.id, 'Digest')]);
    const before = digestOf(path);
    expect((await importFile(path, false)).exit).toBe(0);
    expect(digestOf(path)).toBe(before);
    expect((await importFile(path, true)).exit).toBe(0);
    expect(digestOf(path)).toBe(before);
  });

  it('a dry run writes no client data: every table an import writes reads the same before and after, only the call’s own audit event and operation record are added, and the receipt still counts what would be copied', async () => {
    const [one, two] = await Promise.all(
      ['Import Dry One', 'Import Dry Two'].map(async (name) => await freshClient(name)),
    );
    const spaces = [
      space(String(one?.id), 'Dry', {
        unmapped: [{ code: 'old_q', question: 'Q', answer: 'A' }],
      }),
      space(String(two?.id), 'Dry'),
    ];
    const before = await importStored();
    const kept = await importKept();
    const dry = await importFile(exportFile(spaces), false);
    expect(await importStored()).toEqual(before);
    // Every call is audited and registered for replay, a dry run too: one of each per space,
    // the record saying applied false, and neither naming an answer.
    const now = await importKept();
    const audit = now.audit.filter((row) => !kept.audit.includes(row));
    const operations = now.operations.filter((row) => !kept.operations.includes(row));
    expect([audit.length, operations.length]).toEqual([2, 2]);
    for (const row of operations) expect(row).toContain('"applied": false');
    expect([...audit, ...operations].join('\n')).not.toContain('Dry');
    expect(dry.exit).toBe(0);
    expect(dry.receipt.applied).toBe(false);
    expect(dry.receipt.totals).toMatchObject({ spaces: 2, copied: 2, unmapped: 1, skipped: 0 });
    for (const each of spaces) {
      // oxlint-disable-next-line no-await-in-loop -- one client after another
      expect((await answersOf(each.clientId))['answers']).toEqual({});
    }
  });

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

  it('a client that answered in Ops Astro first is never overwritten: its space is refused and its answer stays', async () => {
    const client = await freshClient('Import Answered First');
    const person = await clientPerson(client.id);
    expect(
      outcome(await answer(client.id, LINE, said('Own words'), { token: person.token })),
    ).toEqual(OK);
    const refused = await importSpace(space(client.id, 'Late'), { apply: true });
    expect(outcome(refused)).toEqual({ status: 409, code: 'VOICE_ALREADY_ANSWERED' });
    expect((await answersOf(client.id))['answers']).toEqual({ [LINE]: said('Own words') });
  });

  it('a client of another business, an id naming nothing and an archived client are each refused by name, and the rest of the file still copies', async () => {
    const good = await freshClient('Import Rest');
    const archived = await freshClient('Import Archived');
    expect(
      outcome(await as('/client/archive', { operationId: randomUUID(), clientId: archived.id })),
    ).toEqual(OK);
    const bravo = await freshClient('Import Bravo', harness.world.bea.token, 'bravo');
    const nothing = randomUUID();
    const before = await importStored();

    const run = await importFile(
      exportFile([
        space(bravo.id, 'Foreign'),
        space(nothing, 'Nothing'),
        space(archived.id, 'Archived'),
        space(good.id, 'Rest'),
      ]),
      true,
    );
    expect(run.exit).toBe(1);
    expect(run.receipt.skipped.map((each) => [each.clientId, each.code])).toEqual([
      [bravo.id, 'NOT_FOUND'],
      [nothing, 'NOT_FOUND'],
      [archived.id, 'CLIENT_ARCHIVED'],
    ]);
    expect(run.receipt.copied.map((each) => each.clientId)).toEqual([good.id]);
    expect(Object.keys((await answersOf(good.id))['answers'] as object).length).toBeGreaterThan(0);
    expect(await voiceCounts(bravo.id)).toEqual({ records: 0, links: 0 });
    expect((await answersOf(archived.id))['answers']).toEqual({});
    expect(await importStored()).not.toEqual(before);
  });

  it('a space holding an answer its question cannot take is refused naming that question, and writes nothing for that client', async () => {
    const client = await freshClient('Import Bad Answer');
    const bad = space(client.id, 'Bad');
    const refused = await importSpace(
      { ...bad, answers: { ...bad.answers, [LINE]: said(['two', 'rows']) } },
      { apply: true },
    );
    expect(outcome(refused)).toEqual({ status: 422, code: 'VOICE_ANSWER_REFUSED' });
    expect(refused.body['names']).toEqual([LINE]);
    expect((await answersOf(client.id))['answers']).toEqual({});
  });

  it('the unmapped answers are kept read only: no answer writes them', async () => {
    const client = await freshClient('Import Read Only');
    const unmapped = [{ code: 'old_q', question: 'Q', answer: 'Kept' }];
    expect(
      outcome(await importSpace(space(client.id, 'Kept', { unmapped }), { apply: true })),
    ).toEqual(OK);
    const person = await clientPerson(client.id);
    const refused = await answer(client.id, 'voice_app_unmapped', said('Changed'), {
      token: person.token,
    });
    expect(outcome(refused)).toEqual({ status: 422, code: 'VOICE_ANSWER_REFUSED' });
    expect((await answersOf(client.id))['unmapped']).toEqual(unmapped);
  });

  it('a teammate without questionnaire:manage, one holding it at one client only, and a client person are refused, and nothing is written', async () => {
    const client = await freshClient('Import Teammate');
    await grantAtClient(tia, client.id, 'questionnaire', 'read');
    await grantAtClient(tia, client.id, 'record', 'write');
    const person = await clientPerson(client.id);
    const before = await importStored();
    for (const token of [tiaToken, person.token]) {
      // oxlint-disable-next-line no-await-in-loop -- one caller after another
      const refused = await importSpace(space(client.id, 'Teammate'), { token, apply: true });
      expect(outcome(refused)).toEqual({ status: 403, code: 'SCOPE_NOT_GRANTED' });
    }
    await harness.world.db.app.withBusiness(harness.world.alpha, async (tx) => {
      await grantTo(
        tx,
        member(tia),
        'manage',
        { kind: 'party', id: client.id },
        false,
        'questionnaire',
      );
    });
    const atOne = await importSpace(space(client.id, 'Teammate'), { token: tiaToken, apply: true });
    expect(outcome(atOne)).toEqual({ status: 403, code: 'SCOPE_NOT_GRANTED' });
    expect(await importStored()).toEqual(before);
  });

  it('an agent is refused an import, under a delegation for that client or none, and nothing is written', async () => {
    const client = await freshClient('Import Agent');
    const delegation = await voiceDelegation(client.id, 'voice_import', ['read', 'write']);
    const before = await importStored();
    for (const credential of [delegation, undefined]) {
      // oxlint-disable-next-line no-await-in-loop -- one route after another
      const refused = await importAsAgent(
        { ...space(client.id, 'Agent'), apply: true },
        credential,
      );
      expect(outcome(refused), String(credential)).toEqual({
        status: 403,
        code: 'DELEGATION_EXCLUDES_OPERATION',
      });
    }
    expect(await importStored()).toEqual(before);
  });
});
