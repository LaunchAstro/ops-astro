// SPDX-License-Identifier: AGPL-3.0-only
//
// The scanner's round (#4004): it claims nothing before its self-test passed
// on fresh signatures, says so in its heartbeat, and asks its test again each
// hour, on new signatures and after the engine was gone.

import { describe, expect, it } from 'vitest';
import type { ScanDatabase } from '../../apps/file-scanner/database.ts';
import type { Engine } from '../../apps/file-scanner/engine.ts';
import { createFileScanner } from '../../apps/file-scanner/scanner.ts';
import { BUSINESS, claimedScan, engineSaying, storedFile } from './file-scanner-world.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const isTestVirus = (text: string): boolean => text.includes('ANTIVIRUS-TEST-FILE');
const sound = (text: string) => (isTestVirus(text) ? { found: 'Eicar-Test-Signature' } : 'clean');

interface Made {
  readonly files?: number;
  readonly ping?: () => Promise<string>;
  /** A database that does not answer a claim. */
  readonly silent?: boolean;
  /** How many heartbeats fail before one is kept. */
  readonly lostBeats?: number;
}

function world(engine: Engine, { files = 1, ping, silent = false, lostBeats = 0 }: Made = {}) {
  let lost = lostBeats;
  let left = files;
  let clock = Date.now();
  const did: string[] = [];
  const beats: unknown[] = [];
  const said: string[] = [];
  const database: ScanDatabase = {
    claim: async () => {
      if (silent) throw new Error('CONNECT_TIMEOUT made-up-address');
      did.push('claim');
      left -= 1;
      return await Promise.resolve(left < 0 ? undefined : claimedScan());
    },
    settle: async (_business, _claimed, outcome) => {
      did.push(outcome.kind === 'clean' ? 'clean' : `${outcome.kind} ${outcome.reason}`);
      return await Promise.resolve(true);
    },
    beat: async (_version, selfTest) => {
      lost -= 1;
      if (lost >= 0) throw new Error('CONNECTION_CLOSED made-up-address');
      beats.push(selfTest);
      await Promise.resolve();
    },
  };
  const scanner = createFileScanner({
    businesses: [BUSINESS],
    database,
    engine,
    source: { open: async () => await Promise.resolve(storedFile()) },
    now: () => clock,
    ...(ping && { ping }),
    say: (line) => void said.push(line),
  });
  return { scanner, did, beats, said, wait: (ms: number) => void (clock += ms) };
}
const dated = (engine: Engine, at: () => Date, name = () => 'ClamAV 1.4.7/1'): Engine => ({
  ...engine,
  version: async () => await Promise.resolve({ name: name(), signaturesAt: at() }),
});

const counting = (answer: () => Promise<string>) => {
  const pinged = { times: 0 };
  const ping = async (): Promise<string> => {
    pinged.times += 1;
    return await answer();
  };
  return { pinged, ping };
};
const sent = async (): Promise<string> => await Promise.resolve('sent');

// oxlint-disable-next-line max-lines-per-function -- the cases share one world
describe('the round', () => {
  it('tests itself, beats, then scans, and names no key', async () => {
    const { scanner, did, beats, said } = world(engineSaying(sound));
    expect(await scanner.round()).toBe(true);
    expect(await scanner.round()).toBe(false);
    expect(did).toEqual(['claim', 'clean', 'claim']);
    expect(beats).toEqual([true]);
    expect(said.join('\n')).not.toContain(BUSINESS);
  });

  it.each([
    ['calls the test virus clean', engineSaying('clean')],
    ['finds a virus in clean text', engineSaying({ found: 'Eicar-Test-Signature' })],
    [
      'calls the test virus by another name',
      engineSaying((text) => (isTestVirus(text) ? { found: 'Heuristics.Encrypted.Zip' } : 'clean')),
    ],
  ])('claims nothing and beats a failed test when the engine %s', async (_name, engine) => {
    const { scanner, did, beats } = world(engine);
    expect(await scanner.round()).toBe(false);
    expect(did).toEqual([]);
    expect(beats).toEqual([false]);
  });

  it('claims nothing and does not beat when the engine names no signatures', async () => {
    const gone = {
      ...engineSaying(sound),
      version: async (): Promise<undefined> => {
        await Promise.resolve();
      },
    };
    const { scanner, did, beats } = world(gone);
    await scanner.round();
    expect([did, beats]).toEqual([[], []]);
  });

  it.each([
    ['47 hours old', -47 * HOUR],
    ['from the future', HOUR],
  ])('claims nothing on signatures %s, and still beats', async (_name, off) => {
    const at = new Date(Date.now() + off);
    const { scanner, did, beats } = world(dated(engineSaying(sound), () => at));
    await scanner.round();
    expect(did).toEqual([]);
    expect(beats).toEqual([true]);
  });

  it('beats each minute, and tests again each hour and on new signatures', async () => {
    let name = 'ClamAV 1.4.7/1';
    const at = new Date();
    const engine = dated(
      engineSaying(sound),
      () => at,
      () => name,
    );
    const { scanner, beats, wait } = world(engine, { files: 0 });
    await scanner.round();
    wait(MINUTE);
    await scanner.round();
    name = 'ClamAV 1.4.7/2';
    wait(MINUTE);
    await scanner.round();
    wait(HOUR);
    await scanner.round();
    expect(beats).toEqual([true, null, true, true]);
  });

  it('claims nothing after a lost heartbeat, and tells the next one of its self-test', async () => {
    let judged = 0;
    const engine: Engine = {
      ...engineSaying(sound),
      judge: async (body, signal) => {
        judged += 1;
        return await engineSaying(sound).judge(body, signal);
      },
    };
    const { scanner, did, beats, wait } = world(engine, { lostBeats: 1 });
    await expect(scanner.round()).rejects.toThrow();
    await scanner.round();
    expect(did).toEqual([]);
    expect(judged, 'the self-test waits its minute').toBe(2);
    wait(MINUTE);
    await scanner.round();
    expect(did).toEqual(['claim', 'clean']);
    expect(beats).toEqual([true]);
  });

  it('proves the engine again before the next claim once it was gone', async () => {
    let gone = false;
    const engine: Engine = {
      ...engineSaying(sound),
      judge: async (body, signal) => await engineSaying(gone ? 'gone' : sound).judge(body, signal),
    };
    const { scanner, did, beats } = world(engine, { files: 2 });
    await scanner.check();
    gone = true;
    await scanner.round();
    await scanner.round();
    expect(did).toEqual(['claim', 'deferred engine_gone']);
    expect(beats).toEqual([true, false]);
  });

  // oxlint-disable-next-line max-lines-per-function -- the cases share one world
  describe('the watcher off the machine', () => {
    it.each<[string, () => Promise<string>, number]>([
      ['five and a half hours', sent, 5.5 * HOUR],
      ['five minutes when it was missed', async () => await Promise.resolve('failed'), 5 * MINUTE],
    ])('is pinged after a sound round, and again after %s', async (_name, answer, pause) => {
      const { pinged, ping } = counting(answer);
      const { scanner, wait } = world(engineSaying(sound), { ping });
      await scanner.round();
      await scanner.round();
      wait(pause - MINUTE);
      await scanner.round();
      expect(pinged.times).toBe(1);
      wait(MINUTE);
      await scanner.round();
      expect(pinged.times).toBe(2);
    });

    const old = new Date(Date.now() - 47 * HOUR);
    it.each<[string, Engine, Made]>([
      ['the self-test failed', engineSaying('clean'), {}],
      ['the signatures are old', dated(engineSaying(sound), () => old), {}],
      ['the database did not answer', engineSaying(sound), { silent: true }],
    ])('is not pinged when %s', async (_name, engine, made) => {
      const { pinged, ping } = counting(sent);
      const { scanner } = world(engine, { ...made, ping });
      await scanner.round().catch(() => {});
      expect(pinged.times).toBe(0);
    });

    it.each<[string, () => Promise<string>]>([
      ['never answers', async () => await new Promise<string>(() => {})],
      ['fails', async () => await Promise.reject(new Error('made-up-token'))],
      ['refuses', async () => await Promise.resolve('failed')],
    ])('stops no scan when it %s', async (_name, answer) => {
      const { ping } = counting(answer);
      const { scanner, did, said } = world(engineSaying(sound), { files: 2, ping });
      await scanner.round();
      await scanner.round();
      expect(did).toEqual(['claim', 'clean', 'claim', 'clean']);
      expect(said.join('\n')).not.toContain('made-up-token');
    });
  });
});
