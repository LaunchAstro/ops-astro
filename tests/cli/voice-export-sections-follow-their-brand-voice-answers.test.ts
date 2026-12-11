// SPDX-License-Identifier: AGPL-3.0-only
/* eslint-disable max-lines-per-function -- one suite on one stand-in server, its cases in order */
//
// The command line's import of a voice app export's other sections, against a stand-in server:
// a space's roadmap answers and consent receipts go in a second call for the same client, after
// its brand voice answers, carrying only the sections' fields. They go when the brand voice
// answers were copied, copied earlier, given in Ops Astro already, or the space has none; when
// the brand voice answers were refused for anything else they wait, named in the receipt. The
// receipt counts what each client's sections copied and kept. Every name and answer is made up.

import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { CliAnswer } from '../../apps/cli/client.ts';
import { VOICE_EXPORT_FORMAT, importVoiceExport } from '../../apps/cli/voice-import.ts';

const folder = mkdtempSync(join(tmpdir(), 'cli-voice-sections-'));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

const fileOf = (spaces: readonly unknown[]): string => {
  const path = join(folder, `${randomUUID()}.json`);
  writeFileSync(path, JSON.stringify({ format: VOICE_EXPORT_FORMAT, spaces }), { mode: 0o600 });
  return path;
};

const SECTIONS = {
  roadmap: { version: 'roadmap-2026-10-13-v1', answers: { 'roadmap-attract-search': {} } },
  consents: [{ revision: 1 }],
};

const spaceOf = (clientId: string, brandVoice = true): Record<string, unknown> => ({
  clientId,
  spaceCode: 'space-cli',
  version: 'voice-2026-10-22-v5',
  answers: brandVoice
    ? {
        q_9b3091711feb: { main: 'Made-up Pty Ltd', followup: '', note: '' },
        q_263d5cddfaf8: { main: '', followup: '', note: ' ' },
      }
    : {},
  submittedAt: null,
  referenceCount: 0,
  ...SECTIONS,
});

const refusal = (code: string): CliAnswer => ({
  status: 409,
  body: { refused: true, code, fixes: [`${code} fix`] },
});

/** A stand-in server answering brand voice calls by `brandVoice` and sections calls with counts. */
function standIn(brandVoice: (clientId: string) => CliAnswer): {
  readonly sent: Record<string, unknown>[];
  readonly run: (verb: string, payload: Readonly<Record<string, unknown>>) => Promise<CliAnswer>;
} {
  const sent: Record<string, unknown>[] = [];
  const run = async (verb: string, payload: Readonly<Record<string, unknown>>) => {
    sent.push({ verb, ...payload });
    const clientId = String(payload['clientId']);
    if (payload['roadmap'] === undefined && payload['consents'] === undefined)
      return await Promise.resolve(brandVoice(clientId));
    return await Promise.resolve({
      status: 200,
      body: {
        code: 'ok',
        detail: {
          clientId,
          spaceCode: payload['spaceCode'],
          roadmap: { copied: 2, kept: 1 },
          consents: { copied: 1, already: 0 },
        },
      },
    });
  };
  return { sent, run };
}

const copiedAnswer = (clientId: string): CliAnswer => ({
  status: 200,
  body: {
    code: 'ok',
    detail: { clientId, spaceCode: 'space-cli', answers: 1, unmapped: 0, submission: false },
  },
});

describe("the command line import of a voice app export's other sections", () => {
  it('each space sends its brand voice answers, then its sections alone in a second call, each under a fresh operation; a dry run names the questions its brand voice answers fill', async () => {
    const ids = [randomUUID(), randomUUID()];
    const { sent, run } = standIn(copiedAnswer);
    const { exit, receipt } = await importVoiceExport(
      run,
      fileOf(ids.map((id) => spaceOf(id))),
      false,
    );
    expect(exit).toBe(0);
    expect(sent.map((one) => [one['clientId'], 'roadmap' in one])).toEqual([
      [ids[0], false],
      [ids[0], true],
      [ids[1], false],
      [ids[1], true],
    ]);
    for (const one of sent.filter((call) => 'roadmap' in call)) {
      expect(Object.keys(one).toSorted()).toEqual([
        'apply',
        'brandVoiceCodes',
        'clientId',
        'consents',
        'operationId',
        'roadmap',
        'spaceCode',
        'verb',
      ]);
      expect(one['apply']).toBe(false);
      expect(one['brandVoiceCodes']).toEqual(['q_9b3091711feb']);
    }
    expect(new Set(sent.map((one) => one['operationId'])).size).toBe(4);
    expect(receipt.sections.totals).toEqual({
      spaces: 2,
      roadmapCopied: 4,
      roadmapKept: 2,
      consentsCopied: 2,
      consentsAlready: 0,
      skipped: 0,
    });
  });

  it('a space with no brand voice answers sends its sections alone, and nothing is skipped for the missing answers', async () => {
    const id = randomUUID();
    const { sent, run } = standIn(copiedAnswer);
    const { exit, receipt } = await importVoiceExport(run, fileOf([spaceOf(id, false)]), true);
    expect(exit).toBe(0);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ clientId: id, apply: true, ...SECTIONS });
    expect(receipt.skipped).toEqual([]);
    expect(receipt.sections.copied.map((one) => one.clientId)).toEqual([id]);
  });

  it('copied earlier or answered in Ops Astro, the sections still go; refused for anything else, they wait and are named', async () => {
    const [earlier, answered, archived] = [randomUUID(), randomUUID(), randomUUID()];
    const codes: Readonly<Record<string, string>> = {
      [earlier]: 'VOICE_ALREADY_COPIED',
      [answered]: 'VOICE_ALREADY_ANSWERED',
      [archived]: 'CLIENT_ARCHIVED',
    };
    const { sent, run } = standIn((clientId) => refusal(String(codes[clientId])));
    const { exit, receipt } = await importVoiceExport(
      run,
      fileOf([spaceOf(earlier), spaceOf(answered), spaceOf(archived)]),
      true,
    );
    expect(exit).toBe(1);
    expect(sent.filter((one) => 'roadmap' in one).map((one) => one['clientId'])).toEqual([
      earlier,
      answered,
    ]);
    expect(receipt.copiedEarlier.map((one) => one.clientId)).toEqual([earlier]);
    expect(receipt.skipped.map((one) => [one.clientId, one.code])).toEqual([
      [answered, 'VOICE_ALREADY_ANSWERED'],
      [archived, 'CLIENT_ARCHIVED'],
    ]);
    expect(receipt.sections.copied.map((one) => one.clientId)).toEqual([earlier, answered]);
    expect(receipt.sections.skipped.map((one) => [one.clientId, one.code])).toEqual([
      [archived, 'BRAND_VOICE_NOT_COPIED'],
    ]);
  });
});
