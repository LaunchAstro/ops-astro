// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: Copying the voice app's roadmap answers and consent receipts: two made-up clients copy theirs and read them back, the receipt counts match the file and the file's digest is unchanged; a dry run writes nothing and a second apply copies nothing, saying why; a roadmap answer never overwrites one the client has; a voice app yes to outside AI never switches model use on; another business's client, an unknown id and an archived client are refused by name while the rest copies; malformed sections, a teammate without the key, a client person and an agent are refused.
/* eslint-disable max-lines-per-function -- one suite on one world, its cases in order */
//
// Copying the voice app's other sections onto Ops Astro clients: the standalone Scaling
// Roadmap's answers go into the brand voice questionnaire's Scaling Roadmap section, matched by
// question source id and only where the client has no answer, and the client's consent
// receipts are kept read only as history, never as the client's AI permission. The shipped
// command line reads a made-up export, never writes it, and sends each space's sections after
// its brand voice answers; a dry run writes nothing and a second apply copies nothing, saying
// why per client. A client of another business, an id naming nothing and an archived client are
// refused by name while the rest copies; a teammate without `questionnaire:manage`, a client
// person and an agent never copy. Every name, answer and receipt is made up.
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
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
  answersOf,
  clientPerson,
  grantAtClient,
  said,
  voiceDelegation,
} from './brand-voice-world.ts';
import {
  bravoOwnerCopies,
  digestOf,
  exportFile,
  importFile,
  importKept,
  removeExports,
} from './brand-voice-import-world.ts';
import {
  ROADMAP_QUESTIONS,
  aiPermissionOf,
  byCode,
  importSections,
  importSectionsAsAgent,
  readBack,
  receipt,
  roadmapOf,
  sectionsSpace,
  sectionsStored,
} from './voice-import-sections-world.ts';

useClientsWorld();
afterEach(removeExports);

const OK = { status: 200, code: 'ok' };

describe.skipIf(serverUrl === undefined)(
  "copying the voice app's other sections onto clients",
  () => {
    it('two clients copy their roadmap answers and consent receipts: questionnaire.get reads each back, the receipt counts match the file, and the file is unchanged', async () => {
      const one = await freshClient('Sections Voice And Roadmap');
      const two = await freshClient('Sections Roadmap Only');
      const roadmapOne = roadmapOf('One');
      const roadmapTwo = roadmapOf('Two', 10);
      const consentsOne = [receipt(1), receipt(2)];
      const consentsTwo = [receipt(7, { allowExternalAi: false })];
      const spaces = [
        sectionsSpace(one.id, 'One', { roadmap: roadmapOne, consents: consentsOne }),
        sectionsSpace(two.id, 'Two', { roadmap: roadmapTwo, consents: consentsTwo, bare: true }),
      ];
      const path = exportFile(spaces);
      const digest = digestOf(path);

      const copied = await importFile(path, true);
      expect(copied.receipt.skipped).toEqual([]);
      expect(copied.exit).toBe(0);
      expect(copied.receipt.copied.map((each) => each.clientId)).toEqual([one.id]);
      expect(copied.receipt.sections.skipped).toEqual([]);
      expect(copied.receipt.sections.totals).toEqual({
        spaces: 2,
        roadmapCopied: ROADMAP_QUESTIONS.length + 10,
        roadmapKept: 0,
        consentsCopied: 3,
        consentsAlready: 0,
        skipped: 0,
      });
      expect(copied.receipt.sections.copied.map((each) => [each.clientId, each.spaceCode])).toEqual(
        spaces.map((each) => [each.clientId, each.spaceCode]),
      );
      expect(digestOf(path)).toBe(digest);

      const readOne = await answersOf(one.id);
      expect(readOne['answers']).toEqual({ ...spaces[0]?.answers, ...byCode(roadmapOne) });
      expect(readOne['consentHistory']).toEqual(readBack(consentsOne));
      const readTwo = await answersOf(two.id);
      expect(readTwo['answers']).toEqual(byCode(roadmapTwo));
      expect(readTwo['consentHistory']).toEqual(readBack(consentsTwo));
    });

    it('a dry run writes nothing and counts what an apply would copy; a second apply copies nothing and says why per client', async () => {
      const client = await freshClient('Sections Dry Then Again');
      const roadmap = roadmapOf('Again', 6);
      const consents = [receipt(3), receipt(4)];
      const path = exportFile([sectionsSpace(client.id, 'Again', { roadmap, consents })]);

      const before = await sectionsStored();
      const kept = await importKept();
      const dry = await importFile(path, false);
      expect(dry.exit).toBe(0);
      expect(dry.receipt.applied).toBe(false);
      expect(dry.receipt.sections.copied).toEqual([
        expect.objectContaining({
          clientId: client.id,
          roadmap: { copied: 6, kept: 0 },
          consents: { copied: 2, already: 0 },
        }),
      ]);
      expect(await sectionsStored()).toEqual(before);
      const added = await importKept();
      expect(added.audit.length - kept.audit.length).toBe(2);
      expect((await answersOf(client.id))['consentHistory']).toEqual([]);

      expect((await importFile(path, true)).exit).toBe(0);
      const after = await sectionsStored();
      const again = await importFile(path, true);
      expect(again.exit).toBe(0);
      expect(again.receipt.copiedEarlier.map((each) => each.clientId)).toEqual([client.id]);
      expect(again.receipt.sections.copied).toEqual([
        expect.objectContaining({
          clientId: client.id,
          roadmap: { copied: 0, kept: 6 },
          consents: { copied: 0, already: 2 },
        }),
      ]);
      expect(await sectionsStored()).toEqual(after);
    });

    it('a roadmap answer never overwrites a Scaling Roadmap answer the client already has, and a client that answered in Ops Astro still gets the rest', async () => {
      const client = await freshClient('Sections Answered First');
      const person = await clientPerson(client.id);
      const [first] = ROADMAP_QUESTIONS;
      const own = said('No', '', 'Own words');
      expect(outcome(await answer(client.id, first?.code, own, { token: person.token }))).toEqual(
        OK,
      );
      expect(
        outcome(await answer(client.id, LINE, said('Own name'), { token: person.token })),
      ).toEqual(OK);
      const roadmap = roadmapOf('Late', 4);
      const path = exportFile([
        sectionsSpace(client.id, 'Late', { roadmap, consents: [receipt(5)] }),
      ]);

      const copied = await importFile(path, true);
      expect(copied.receipt.skipped.map((each) => each.code)).toEqual(['VOICE_ALREADY_ANSWERED']);
      expect(copied.receipt.sections.copied).toEqual([
        expect.objectContaining({
          roadmap: { copied: 3, kept: 1 },
          consents: { copied: 1, already: 0 },
        }),
      ]);
      const read = await answersOf(client.id);
      expect(read['answers']).toEqual({
        ...byCode(roadmap),
        [String(first?.code)]: own,
        [LINE]: said('Own name'),
      });
    });

    it('copying a receipt that said yes to outside AI never switches the client’s model use on', async () => {
      const client = await freshClient('Sections AI Choice');
      const before = await aiPermissionOf(client.id);
      const copied = await importSections(
        client.id,
        { consents: [receipt(1, { allowExternalAi: true })] },
        { apply: true },
      );
      expect(outcome(copied)).toEqual(OK);
      expect(await aiPermissionOf(client.id)).toEqual(before);
      expect(before).toMatchObject({ model_egress: false });
    });

    it('another business’s client, an id naming nothing and an archived client are each refused by name, and the rest of the file still copies', async () => {
      await bravoOwnerCopies();
      const good = await freshClient('Sections Rest');
      const archived = await freshClient('Sections Archived');
      expect(
        outcome(await as('/client/archive', { operationId: randomUUID(), clientId: archived.id })),
      ).toEqual(OK);
      const bravo = await freshClient('Sections Bravo', harness.world.bea.token, 'bravo');
      const nobody = randomUUID();
      const sections = { roadmap: roadmapOf('Rest', 3), consents: [receipt(1)], bare: true };
      const path = exportFile([
        sectionsSpace(bravo.id, 'Bravo', sections),
        sectionsSpace(nobody, 'Nobody', sections),
        sectionsSpace(archived.id, 'Archived', sections),
        sectionsSpace(good.id, 'Rest', sections),
      ]);

      const copied = await importFile(path, true);
      expect(copied.exit).toBe(1);
      expect(copied.receipt.sections.skipped.map((each) => [each.clientId, each.code])).toEqual([
        [bravo.id, 'NOT_FOUND'],
        [nobody, 'NOT_FOUND'],
        [archived.id, 'CLIENT_ARCHIVED'],
      ]);
      expect(copied.receipt.sections.copied.map((each) => each.clientId)).toEqual([good.id]);
      for (const [clientId, token, key] of [
        [archived.id, harness.world.ada.token, 'alpha'],
        [bravo.id, harness.world.bea.token, 'bravo'],
      ] as const) {
        // oxlint-disable-next-line no-await-in-loop -- each refused client is untouched
        const read = await answersOf(clientId, token, key);
        expect(read['answers']).toEqual({});
        expect(read['consentHistory']).toEqual([]);
      }
    });

    it('a roadmap answer its question cannot take is refused naming that question, an unknown source id is refused naming roadmap, and nothing of that call is written', async () => {
      const client = await freshClient('Sections Bad Roadmap');
      const [first] = ROADMAP_QUESTIONS;
      const before = await sectionsStored();
      const bad = await importSections(
        client.id,
        {
          roadmap: {
            version: 'roadmap-2026-10-13-v1',
            answers: { [String(first?.sourceId)]: said('Maybe') },
          },
          consents: [receipt(1)],
        },
        { apply: true },
      );
      expect(outcome(bad)).toEqual({ status: 422, code: 'VOICE_ANSWER_REFUSED' });
      expect(bad.body['names']).toEqual([first?.code]);
      const unknown = await importSections(
        client.id,
        {
          roadmap: {
            version: 'roadmap-2026-10-13-v1',
            answers: { 'roadmap-made-up': said('Yes') },
          },
        },
        { apply: true },
      );
      expect(outcome(unknown)).toEqual({ status: 422, code: 'VOICE_ANSWER_REFUSED' });
      expect(unknown.body['names']).toEqual(['roadmap']);
      expect(await sectionsStored()).toEqual(before);
    });

    it('a malformed roadmap or receipt, and a call carrying brand voice answers with its sections, are refused naming the field', async () => {
      const client = await freshClient('Sections Malformed');
      const before = await sectionsStored();
      for (const [sections, field] of [
        [{ roadmap: { version: 'roadmap-2026-01-01-v9', answers: {} } }, 'roadmap'],
        [
          { roadmap: roadmapOf('Odd'), consents: [{ ...receipt(1), userId: randomUUID() }] },
          'consents',
        ],
        [{ consents: [receipt(1), receipt(1)] }, 'consents'],
        [{ consents: [receipt(1, { privacySourceSha256: 'not-a-digest' })] }, 'consents'],
        [{ consents: [receipt(1, { acceptedAt: '2999-01-01T00:00:00.000Z' })] }, 'consents'],
        [{ consents: [receipt(1)], answers: { [LINE]: said('Both') } }, 'answers'],
      ] as const) {
        // oxlint-disable-next-line no-await-in-loop -- one malformed call after another
        const refused = await importSections(client.id, sections, { apply: true });
        expect(outcome(refused), field).toEqual({ status: 422, code: 'FIELD_VALUE_INVALID' });
        expect(refused.body['names'], field).toEqual([field]);
      }
      expect(await sectionsStored()).toEqual(before);
    });

    it('a teammate without questionnaire:manage, a client person and an agent are refused a sections call, and nothing is written', async () => {
      const client = await freshClient('Sections Not Theirs');
      await grantAtClient(tia, client.id, 'questionnaire', 'read');
      const person = await clientPerson(client.id);
      const sections = { roadmap: roadmapOf('Nope', 2), consents: [receipt(1)] };
      const before = await sectionsStored();
      for (const token of [tiaToken, person.token]) {
        // oxlint-disable-next-line no-await-in-loop -- one caller after another
        const refused = await importSections(client.id, sections, { token, apply: true });
        expect(outcome(refused)).toEqual({ status: 403, code: 'SCOPE_NOT_GRANTED' });
      }
      const delegation = await voiceDelegation(client.id, 'voice_import', ['read', 'write']);
      for (const credential of [delegation, undefined]) {
        // oxlint-disable-next-line no-await-in-loop -- under a delegation, then none
        const refused = await importSectionsAsAgent(client.id, sections, credential);
        expect(outcome(refused), String(credential)).toEqual({
          status: 403,
          code: 'DELEGATION_EXCLUDES_OPERATION',
        });
      }
      expect(await sectionsStored()).toEqual(before);
    });
  },
);
