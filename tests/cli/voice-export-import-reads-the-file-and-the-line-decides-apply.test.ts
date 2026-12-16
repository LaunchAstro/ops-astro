// SPDX-License-Identifier: AGPL-3.0-only
/* eslint-disable max-lines-per-function -- one suite on one stand-in server, its cases in order */
//
// The command line's import of a voice app export, against a stand-in server: the line, never
// the file, decides whether a space is applied and which operation it is, so a file copied
// from an earlier run cannot turn a dry run into a copy or replay an old one. A file that
// cannot be read, parsed or recognised is refused before anything is sent, in words that quote
// none of it. Each server answer lands in the receipt: a refusal skips its space with exit 1, a
// failure with exit 4, no answer with exit 3, and the other spaces still go. A space an earlier
// run copied is listed as copied earlier, not skipped, and leaves the exit as it was.
// Every name and answer is made up.

import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { main } from '../../apps/cli/main.ts';
import type { CliAnswer, Run } from '../../apps/cli/client.ts';
import {
  VOICE_EXPORT_FORMAT,
  VoiceExportUnreadable,
  importVoiceExport,
} from '../../apps/cli/voice-import.ts';
import { run as runCli } from './preset-stand-in.ts';

const CANARY = `CANARY-voice-export-${randomUUID().slice(0, 8)}`;
const folder = mkdtempSync(join(tmpdir(), 'cli-voice-export-'));
afterAll(() => rmSync(folder, { recursive: true, force: true }));
afterEach(() => vi.unstubAllGlobals());

const written = (name: string, text: string): string => {
  const path = join(folder, name);
  writeFileSync(path, text, { mode: 0o600 });
  return path;
};

const spaceOf = (clientId: string): Record<string, unknown> => ({
  clientId,
  spaceCode: 'space-cli',
  version: 'voice-2026-10-22-v5',
  answers: { q_9b3091711feb: { main: `${CANARY} Pty Ltd`, followup: '', note: '' } },
  submittedAt: null,
  referenceCount: 0,
  // A file carrying its own apply and operation: the line's win.
  apply: true,
  operationId: 'from-the-file',
  // A field the format does not name: never sent.
  createdAt: { main: CANARY, followup: '', note: '' },
});

const exportOf = (spaces: readonly unknown[]): string =>
  JSON.stringify({ format: VOICE_EXPORT_FORMAT, spaces });

const ok = (body: Readonly<Record<string, unknown>>): CliAnswer => ({
  status: 200,
  body: { code: 'ok', detail: { ...body, answers: 1, unmapped: 0, submission: false } },
});

describe('the command line import of a voice app export', () => {
  it('sends each space’s own fields with the line’s apply and a fresh operation, never the file’s or another field', async () => {
    const sent: Record<string, unknown>[] = [];
    const run: Run = async (verb, payload) => {
      sent.push({ verb, ...payload });
      return await Promise.resolve(
        ok({ clientId: payload['clientId'], spaceCode: payload['spaceCode'] }),
      );
    };
    const path = written('two.json', exportOf([spaceOf(randomUUID()), spaceOf(randomUUID())]));
    const dry = await importVoiceExport(run, path, false);
    expect(dry.exit).toBe(0);
    expect(sent.map((one) => [one['verb'], one['apply']])).toEqual([
      ['questionnaire.import', false],
      ['questionnaire.import', false],
    ]);
    const ids = sent.map((one) => one['operationId']);
    expect(ids).not.toContain('from-the-file');
    expect(new Set(ids).size).toBe(2);
    for (const one of sent) {
      expect(Object.keys(one).toSorted()).toEqual([
        'answers',
        'apply',
        'clientId',
        'operationId',
        'referenceCount',
        'spaceCode',
        'submittedAt',
        'verb',
        'version',
      ]);
    }
    expect(JSON.stringify(dry.receipt)).not.toContain(CANARY);
  });

  it('a refusal, a failure and no answer each skip their space, the rest still go, and the exit is the worst', async () => {
    const answers: (() => Promise<CliAnswer>)[] = [
      () =>
        Promise.resolve({
          status: 409,
          body: { refused: true, code: 'CLIENT_ARCHIVED', fixes: ['Unarchive it.'] },
        }),
      () => Promise.resolve({ status: 500, body: { code: 'SERVICE_UNAVAILABLE' } }),
      () => Promise.reject(new Error(`socket closed ${CANARY}`)),
      () => Promise.resolve(ok({ clientId: 'c', spaceCode: 'space-cli' })),
    ];
    let at = 0;
    const run = async () => await (answers[at++] as () => Promise<CliAnswer>)();
    const ids = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    const { exit, receipt } = await importVoiceExport(
      run,
      written('four.json', exportOf(ids.map((id) => spaceOf(id)))),
      true,
    );
    expect(receipt.skipped.map((one) => [one.clientId, one.code])).toEqual([
      [ids[0], 'CLIENT_ARCHIVED'],
      [ids[1], 'HTTP_500'],
      [ids[2], 'NO_ANSWER'],
    ]);
    expect(receipt.totals).toMatchObject({ spaces: 4, copied: 1, skipped: 3 });
    expect(exit).toBe(4);
    expect(JSON.stringify(receipt)).not.toContain(CANARY);
  });

  it('a space an earlier run copied is listed as copied earlier, never as skipped, and leaves the exit at 0', async () => {
    const answers: CliAnswer[] = [
      {
        status: 409,
        body: { refused: true, code: 'VOICE_ALREADY_COPIED', fixes: ['Copied earlier.'] },
      },
      {
        status: 409,
        body: { refused: true, code: 'VOICE_ALREADY_ANSWERED', fixes: ['Answered here.'] },
      },
      ok({ clientId: 'c', spaceCode: 'space-cli' }),
    ];
    let at = 0;
    const run = async () => await Promise.resolve(answers[at++] as CliAnswer);
    const ids = [randomUUID(), randomUUID(), randomUUID()];
    const path = written('earlier.json', exportOf(ids.map((id) => spaceOf(id))));
    const { exit, receipt } = await importVoiceExport(run, path, true);
    expect(receipt.copiedEarlier).toEqual([{ clientId: ids[0], spaceCode: 'space-cli' }]);
    expect(receipt.skipped.map((one) => [one.clientId, one.code])).toEqual([
      [ids[1], 'VOICE_ALREADY_ANSWERED'],
    ]);
    expect(receipt.totals).toEqual({
      spaces: 3,
      copied: 1,
      answers: 1,
      unmapped: 0,
      submissions: 0,
      skipped: 1,
      copiedEarlier: 1,
    });
    expect(exit).toBe(1);

    at = 0;
    answers.splice(1, 1);
    const alone = await importVoiceExport(
      run,
      written(
        'earlier-only.json',
        exportOf([spaceOf(ids[0] as string), spaceOf(ids[2] as string)]),
      ),
      true,
    );
    expect([alone.exit, alone.receipt.skipped]).toEqual([0, []]);
  });

  it.each([
    ['missing', join(folder, 'never-written.json')],
    ['not JSON', 'broken.json'],
    ['another format', 'other.json'],
    ['no spaces list', 'nolist.json'],
  ])(
    'a file that is %s is refused before anything is sent, quoting none of it',
    async (_case, name) => {
      const texts: Readonly<Record<string, string>> = {
        'broken.json': `{"format": "${CANARY}`,
        'other.json': JSON.stringify({ format: CANARY, spaces: [] }),
        'nolist.json': JSON.stringify({ format: VOICE_EXPORT_FORMAT, spaces: CANARY }),
      };
      const path = name.startsWith('/') ? name : written(name, texts[name] ?? '');
      let sent = 0;
      const run = async (): Promise<CliAnswer> => {
        sent += 1;
        return await Promise.reject(new Error('never sent'));
      };
      const refused = await importVoiceExport(run, path, true).catch((cause: unknown) => cause);
      expect(refused).toBeInstanceOf(VoiceExportUnreadable);
      expect(String((refused as Error).message)).not.toContain(CANARY);
      expect(sent).toBe(0);
    },
  );

  it.each(['--json', '--body-file'])('reads the voice file even with %s', async (flag) => {
    const space = spaceOf(randomUUID());
    const path = written('one.json', exportOf([space]));
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(ok(space).body)));
    const result = await runCli(['questionnaire.import', '--file', path, flag, 'ignored'], {
      OPS_ASTRO_BUSINESS: 'alpha',
      OPS_ASTRO_TOKEN: 'made-up-cli-token',
    });
    expect(result.code, result.err).toBe(0);
    expect(JSON.parse(result.out)).toMatchObject({ applied: false, totals: { copied: 1 } });
  });

  it('--apply without --file, and --file on another operation, are usage refusals', async () => {
    for (const argv of [
      ['questionnaire.import', '--apply', '--json', '{}'],
      ['task.read', '--file', join(folder, 'x.json')],
      ['client.list', '--apply'],
    ]) {
      const out: string[] = [];
      const err: string[] = [];
      // oxlint-disable-next-line no-await-in-loop -- one line after another
      const exit = await main(
        argv,
        { OPS_ASTRO_TOKEN: 'never-read' },
        {
          out: (line: string) => void out.push(line),
          err: (line: string) => void err.push(line),
          stdin: async () => await Promise.reject(new Error('stdin is never read')),
        },
      );
      expect([exit, out], argv.join(' ')).toEqual([2, []]);
      expect(err.join('\n')).toMatch(/--(apply|file)/u);
    }
  });
});
