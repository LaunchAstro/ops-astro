// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: Voice import isolation for the roadmap and consent sections: two businesses and two clients; a sections call never reaches the other business's client and is refused as an id naming nothing; no other client's answers or consent history change; a planted marker in roadmap answers and receipts never reaches the receipt, a refusal, the audit chain or the console.
/* eslint-disable max-lines-per-function -- one suite on one world, its cases in order */
//
// Voice import isolation for the roadmap and consent sections, a security proof: two
// businesses, two clients in the first and one in the second, each owner importing its own
// business's file. A sections call never reaches a client of the other business: it is refused
// exactly as an id naming nothing, and no other client's answers or consent history change. A
// planted marker in every roadmap answer, every receipt text and a malformed source id never
// reaches the command line's output, a refusal, the audit chain or the console. Every name,
// answer and receipt is made up.

import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { consoleLine } from '../support/console-text.ts';
import { serverUrl } from '../acceptance/world.ts';
import { harness, outcome, useClientsWorld } from '../authority/c32-clients-world.ts';
import { freshClient } from './client-record-world.ts';
import { answersOf, said } from './brand-voice-world.ts';
import {
  bravoOwnerCopies,
  exportFile,
  importFile,
  removeExports,
} from './brand-voice-import-world.ts';
import {
  importSections,
  receipt,
  roadmapOf,
  sectionsSpace,
} from './voice-import-sections-world.ts';

useClientsWorld();
afterEach(removeExports);

const CANARY = `CANARY-voice-sections-${randomUUID().slice(0, 8)}`;

/** A receipt whose every free text carries the canary. */
const plantedReceipt = (revision: number): ReturnType<typeof receipt> =>
  receipt(revision, {
    noticeVersion: `notice ${CANARY}`,
    privacyVersion: `privacy ${CANARY}`,
    privacySourceUrl: `https://example.test/${CANARY}`,
    termsSourceUrl: `https://example.test/terms/${CANARY}`,
    termsPolicyId: `policy ${CANARY}`,
  });

const planted = { roadmap: roadmapOf(CANARY, 5), consents: [plantedReceipt(1)] };

/** The audit rows the import wrote, as text for a search. */
const auditText = async (): Promise<string> =>
  JSON.stringify(
    await harness.world.db.admin.execute(
      "select a.* from public.audit_events a where a.command = 'questionnaire.import'",
    ),
  );

describe.skipIf(serverUrl === undefined)(
  'voice-import isolation for the roadmap and consent sections',
  () => {
    it("an owner's sections call never reaches the other business's client: refused exactly as an id naming nothing, every other client unchanged", async () => {
      await bravoOwnerCopies();
      const a1 = await freshClient('Sections Iso Alpha One');
      const a2 = await freshClient('Sections Iso Alpha Two');
      const b = await freshClient('Sections Iso Bravo', harness.world.bea.token, 'bravo');
      const sections = { roadmap: roadmapOf('Iso', 4), consents: [receipt(1)] };

      for (const [name, token, key, target] of [
        ['alpha owner, bravo client', harness.world.ada.token, 'alpha', b.id],
        ['bravo owner, alpha client', harness.world.bea.token, 'bravo', a1.id],
      ] as const) {
        const fake = randomUUID();
        for (const apply of [false, true]) {
          // oxlint-disable-next-line no-await-in-loop -- the foreign client, then its twin
          const foreign = await importSections(target, sections, { token, key, apply });
          // oxlint-disable-next-line no-await-in-loop -- an id naming nothing
          const nothing = await importSections(fake, sections, { token, key, apply });
          expect(outcome(foreign), name).toEqual({ status: 404, code: 'NOT_FOUND' });
          expect(foreign.text.replaceAll(target, 'ID'), name).toBe(
            nothing.text.replaceAll(fake, 'ID'),
          );
        }
      }
      for (const [clientId, token, key] of [
        [a1.id, harness.world.ada.token, 'alpha'],
        [a2.id, harness.world.ada.token, 'alpha'],
        [b.id, harness.world.bea.token, 'bravo'],
      ] as const) {
        // oxlint-disable-next-line no-await-in-loop -- each client is untouched
        const read = await answersOf(clientId, token, key);
        expect(read['answers']).toEqual({});
        expect(read['consentHistory']).toEqual([]);
      }

      const alpha = await importFile(
        exportFile([sectionsSpace(a1.id, 'AlphaOwn', { ...sections, bare: true })]),
        true,
      );
      const bravo = await importFile(
        exportFile([
          sectionsSpace(b.id, 'BravoOwn', {
            roadmap: roadmapOf('BravoOwn', 4),
            consents: [receipt(9)],
            bare: true,
          }),
        ]),
        true,
        harness.world.bea.token,
        'bravo',
      );
      expect([alpha.exit, bravo.exit]).toEqual([0, 0]);
      const readA2 = await answersOf(a2.id);
      expect(readA2['answers']).toEqual({});
      expect(readA2['consentHistory']).toEqual([]);
      const readA1 = await answersOf(a1.id);
      expect(JSON.stringify(readA1)).not.toContain('BravoOwn');
      expect(readA1['consentHistory']).toEqual([expect.objectContaining({ revision: 1 })]);
      const readB = await answersOf(b.id, harness.world.bea.token, 'bravo');
      expect(readB['consentHistory']).toEqual([expect.objectContaining({ revision: 9 })]);
    });

    it("the file's content never reaches the receipt, a refusal, the audit chain or the console", async () => {
      const good = await freshClient('Sections Canary');
      const foreign = await freshClient('Sections Canary Bravo', harness.world.bea.token, 'bravo');
      const odd = await freshClient('Sections Canary Odd');

      const logged: string[] = [];
      const capture = (...parts: unknown[]) => void logged.push(consoleLine(...parts));
      const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) =>
        vi.spyOn(console, level).mockImplementation(capture),
      );
      let spoken: string;
      try {
        const oddSource = {
          version: 'roadmap-2026-10-13-v1',
          answers: { [`roadmap-${CANARY}`]: said('Yes', '', CANARY) },
        };
        const badValue = {
          version: 'roadmap-2026-10-13-v1',
          answers: { 'roadmap-attract-search': said(CANARY, CANARY, CANARY) },
        };
        const answers = [
          await importSections(foreign.id, planted, { apply: true }),
          await importSections(odd.id, { roadmap: oddSource }, { apply: true }),
          await importSections(odd.id, { roadmap: badValue }, { apply: true }),
          await importSections(
            odd.id,
            { consents: [{ ...plantedReceipt(2), extra: CANARY }] },
            {
              apply: true,
            },
          ),
          await importSections(
            odd.id,
            { roadmap: { ...planted.roadmap, version: CANARY } },
            {
              apply: true,
            },
          ),
        ];
        const file = [
          sectionsSpace(good.id, CANARY, { ...planted, bare: true }),
          sectionsSpace(foreign.id, CANARY, { ...planted, bare: true }),
          sectionsSpace(odd.id, CANARY, { roadmap: oddSource, bare: true }),
        ];
        const dry = await importFile(exportFile(file), false);
        const wet = await importFile(exportFile(file), true);
        spoken = [...answers.map((one) => one.text), JSON.stringify(dry), JSON.stringify(wet)].join(
          '\n',
        );
        expect(wet.receipt.sections.copied.map((one) => one.clientId)).toEqual([good.id]);
      } finally {
        for (const spy of spies) spy.mockRestore();
      }
      expect(spoken).not.toContain(CANARY);
      expect(logged.join('\n')).not.toContain(CANARY);
      expect(await auditText()).not.toContain(CANARY);
      expect(JSON.stringify(await answersOf(good.id))).toContain(CANARY);
      expect((await answersOf(odd.id))['consentHistory']).toEqual([]);
    });
  },
);
