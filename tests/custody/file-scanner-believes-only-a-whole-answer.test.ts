// SPDX-License-Identifier: AGPL-3.0-only
//
// The engine's answer as the scanner reads it (#4004), over a made-up `docker`
// that says what a case tells it to. The real engine is held by
// tests/ci/file-scanner-engine.test.ts.

import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createEngine, SCANNING_CONTAINER } from '../../apps/file-scanner/engine.ts';
import { chunksOf, digestOf, FILE, standingStill } from './file-scanner-world.ts';

let folder: string;
/** A command that keeps its arguments, reads its input, and then runs `body`. */
function docker(body: string): string {
  const file = join(folder, 'docker');
  writeFileSync(
    file,
    `#!/bin/sh\nprintf '%s\\n' "$1" "$2" "$3" "$4" "$5" >'${folder}/arguments'\n` +
      `env >'${folder}/environment'\n${body}\n`,
  );
  chmodSync(file, 0o700);
  return file;
}
const never = (): AbortSignal => new AbortController().signal;
const judged = async (body: string) =>
  await createEngine({ docker: docker(body) }).judge(chunksOf(FILE), never());
const versionOf = async (line: string, code = 0) =>
  await createEngine({ docker: docker(`echo '${line}'; exit ${String(code)}`) }).version();
const SUM = 'sum=$(shasum -a 256 2>/dev/null || sha256sum); sum="${sum%% *}  -"';

beforeAll(() => {
  folder = mkdtempSync(join(tmpdir(), 'ops-astro-scanner-engine-'));
});
afterAll(() => rmSync(folder, { recursive: true, force: true }));

// oxlint-disable-next-line max-lines-per-function -- the cases share one world
describe("the engine's answer", () => {
  it('is a verdict with the digest of what reached it, and a fixed command line', async () => {
    process.env['MADE_UP_SECRET'] = 'made-up';
    try {
      expect(await judged(`${SUM}; echo 'stream: OK'; echo "$sum"`)).toEqual({
        kind: 'clean',
        digest: digestOf(FILE),
      });
    } finally {
      delete process.env['MADE_UP_SECRET'];
    }
    expect(readFileSync(join(folder, 'arguments'), 'utf8').split('\n')).toEqual([
      'exec',
      '-i',
      SCANNING_CONTAINER,
      'sh',
      '-c',
      '',
    ]);
    expect(readFileSync(join(folder, 'environment'), 'utf8')).not.toContain('MADE_UP_SECRET');
  });

  it('names what was found', async () => {
    const answer = `${SUM}; echo 'stream: Win.Test.EICAR_HDB-1 FOUND'; echo "$sum"; exit 1`;
    expect(await judged(answer)).toEqual({
      kind: 'found',
      name: 'Win.Test.EICAR_HDB-1',
      digest: digestOf(FILE),
    });
  });

  it.each([
    ['clean at another exit code', `${SUM}; echo 'stream: OK'; echo "$sum"; exit 2`],
    ['found at exit 0', `${SUM}; echo 'stream: X FOUND'; echo "$sum"`],
    ['clean without a digest', `cat >/dev/null; echo 'stream: OK'`],
    ['clean and more', `${SUM}; echo 'stream: OK'; echo 'stream: X FOUND'; echo "$sum"`],
    ['an error', `${SUM}; echo 'stream: size limit exceeded. ERROR'; echo "$sum"; exit 2`],
    ['nothing', 'cat >/dev/null'],
    ['a death', 'kill -9 $$'],
  ])('is none when it is %s', async (_name, body) => {
    expect(await judged(body)).toEqual({ kind: 'gone' });
  });

  it('is none when the command is not there', async () => {
    const engine = createEngine({ docker: join(folder, 'nowhere') });
    expect(await engine.judge(chunksOf(FILE), never())).toEqual({ kind: 'gone' });
    expect(await engine.version()).toBeUndefined();
  });

  it('is none for a file that breaks off, whatever the engine says of its part', async () => {
    const engine = createEngine({
      docker: docker(`${SUM}; echo 'stream: OK'; echo "$sum"; touch '${folder}/answered'`),
    });
    expect(await engine.judge(chunksOf(FILE, true), never())).toEqual({ kind: 'gone' });
    expect(existsSync(join(folder, 'answered')), 'the client was ended first').toBe(false);
  });

  it.each([
    ['the engine is slow', 'cat >/dev/null; exec sleep 30', () => chunksOf(FILE)],
    ['the file stands still', 'exec cat >/dev/null', standingStill],
  ])('ends with its signal when %s', async (_name, body, file) => {
    const engine = createEngine({ docker: docker(body) });
    const started = Date.now();
    expect(await engine.judge(file(), AbortSignal.timeout(300))).toEqual({ kind: 'gone' });
    expect(Date.now() - started).toBeLessThan(10_000);
  });

  it('dates its signatures in UTC, and is unknown without them', async () => {
    expect(await versionOf('ClamAV 1.4.7/27862/Thu Dec 24 09:25:11 2026')).toEqual({
      name: 'ClamAV 1.4.7/27862',
      signaturesAt: new Date('2026-12-24T09:25:11Z'),
    });
    expect(await versionOf('ClamAV 1.4.7')).toBeUndefined();
    expect(await versionOf('ClamAV 1.4.7/27862/Thu Dec 24 09:25:11 2026', 1)).toBeUndefined();
  });
});
