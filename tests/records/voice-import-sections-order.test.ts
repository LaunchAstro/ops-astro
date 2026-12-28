// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: A space's brand voice answers before its roadmap: a dry run counts a roadmap answer the same space's brand voice answers will have written as kept, as the apply does; a roadmap copied first never makes a later brand voice copy claim its answers were copied; brandVoiceCodes on an apply or malformed is refused naming it.
/* eslint-disable max-lines-per-function -- one suite on one world, its cases in order */
//
// A space's brand voice answers and its roadmap answers land in one questionnaire, the brand
// voice answers first. A dry run counts a roadmap answer that the same space's brand voice
// answers will already have written as kept, exactly as the apply does. A roadmap copied onto
// a client that has no brand voice answers yet never makes a later brand voice copy claim that
// its answers were copied. Every name and answer is made up.

import { describe, expect, it, afterEach } from 'vitest';
import { serverUrl } from '../acceptance/world.ts';
import { harness, outcome, useClientsWorld } from '../authority/c32-clients-world.ts';
import { freshClient } from './client-record-world.ts';
import { answersOf, said } from './brand-voice-world.ts';
import {
  exportFile,
  importFile,
  importSpace,
  removeExports,
  space,
} from './brand-voice-import-world.ts';
import {
  ROADMAP_QUESTIONS,
  ROADMAP_VERSION,
  importSections,
  roadmapOf,
  sectionsStored,
} from './voice-import-sections-world.ts';

useClientsWorld();
afterEach(removeExports);

const OK = { status: 200, code: 'ok' };
const [FIRST, SECOND] = ROADMAP_QUESTIONS;

/** Each copied client's roadmap counts in a run's receipt. */
const roadmapCounts = (run: Awaited<ReturnType<typeof importFile>>): unknown =>
  run.receipt.sections.copied.map((each) => each.roadmap);

describe.skipIf(serverUrl === undefined)('a space’s brand voice answers before its roadmap', () => {
  it('a dry run counts a roadmap answer the same space’s brand voice answers will have written as kept, exactly as the apply does, and the brand voice answer stands', async () => {
    const client = await freshClient('Sections Shared Question');
    const base = space(client.id, 'Shared');
    const both = {
      ...base,
      answers: { ...base.answers, [String(FIRST?.code)]: said('Yes') },
      roadmap: {
        version: ROADMAP_VERSION,
        answers: { [String(FIRST?.sourceId)]: said('No'), [String(SECOND?.sourceId)]: said('No') },
      },
    };
    const path = exportFile([both]);

    const dry = await importFile(path, false);
    const copied = await importFile(path, true);

    expect(roadmapCounts(dry)).toEqual([{ copied: 1, kept: 1 }]);
    expect(roadmapCounts(copied)).toEqual(roadmapCounts(dry));
    const read = await answersOf(client.id, harness.world.ada.token, 'alpha');
    const answers = read['answers'] as Readonly<Record<string, { readonly main: string }>>;
    expect(answers[String(FIRST?.code)]?.main).toBe('Yes');
    expect(answers[String(SECOND?.code)]?.main).toBe('No');
  });

  it('a roadmap copied onto a client with no brand voice answers never makes a later brand voice copy claim its answers were copied: it is refused as answered here, and nothing is written', async () => {
    const client = await freshClient('Sections Roadmap First');
    expect(
      outcome(await importSections(client.id, { roadmap: roadmapOf('Early', 2) }, { apply: true })),
    ).toEqual(OK);
    const before = await sectionsStored();

    const later = await importSpace(space(client.id, 'Later'), { apply: true });

    expect(outcome(later).code).toBe('VOICE_ALREADY_ANSWERED');
    expect(await sectionsStored()).toEqual(before);
  });

  it('brandVoiceCodes on an apply, or not a list of question codes, is refused naming it, and nothing is written', async () => {
    const client = await freshClient('Sections Codes Malformed');
    const before = await sectionsStored();
    for (const [codes, apply] of [
      [[String(FIRST?.code)], true],
      ['not-a-list', false],
      [['Not A Code'], false],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- one malformed call after another
      const refused = await importSections(
        client.id,
        { roadmap: roadmapOf('Codes', 2), brandVoiceCodes: codes },
        { apply },
      );
      expect(outcome(refused), String(codes)).toEqual({ status: 422, code: 'FIELD_VALUE_INVALID' });
      expect(refused.body['names'], String(codes)).toEqual(['brandVoiceCodes']);
    }
    expect(await sectionsStored()).toEqual(before);
  });
});
