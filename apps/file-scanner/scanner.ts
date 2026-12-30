// SPDX-License-Identifier: AGPL-3.0-only
//
// The scanner's round (#4004): one file at a time, from each business in turn.
//
// It claims only while the engine is proven. The self-test, the harmless test
// virus refused by name and a clean text passed, is made at the start, each
// hour, on new signatures and after the engine was gone. Signatures must be
// under 47 hours old, an hour inside the database's own limit, so that a claim
// is not taken for a verdict the database would refuse.
//
// The heartbeat goes out each minute the engine answers, also while nothing is
// claimed: it carries the failed test or the old signatures to the database,
// where the uploads switch reads them. An engine that is gone beats nothing,
// and that silence is the alert.
//
// The watcher off the machine counts every ping against a small monthly plan,
// so it is pinged every five and a half hours, inside its window of six. After
// a ping that failed the next is five minutes later. It is pinged only after a round in which the database answered for every business, the
// self-test stood and the signatures were fresh. Nothing waits for it: a
// watcher that does not answer costs a line and no scan.
//
// A line says what happened and a scan's id,
// never a key, a name or an error's words.

import type { ScanDatabase } from './database.ts';
import type { Engine, EngineVersion } from './engine.ts';
import type { ObjectSource } from './gate.ts';
import { scanFile } from './scan.ts';

export interface FileScannerOptions {
  readonly businesses: readonly string[];
  readonly database: ScanDatabase;
  readonly engine: Engine;
  readonly source: ObjectSource;
  readonly say: (line: string) => void;
  /** The ping of the watcher off the machine: answers how it went, in a word. */
  readonly ping?: () => Promise<string>;
  readonly now?: () => number;
}

export interface FileScanner {
  /** The heartbeat and self-test, when due; answers whether a file may be claimed. */
  check(): Promise<boolean>;
  /** One due file of each business; answers whether there was any. */
  round(): Promise<boolean>;
}

const BEAT_MS = 60_000;
const PING_MS = 5.5 * 60 * 60_000;
const PING_AGAIN_MS = 5 * 60_000;
const TEST_MS = 60 * 60_000;
const OLDEST_MS = 47 * 60 * 60_000;
const SELF_TEST_MS = 60_000;

/** The EICAR test text, put together here so that no scanner takes this file for it. */
const TEST_VIRUS = [
  'X5O!P%@AP[4\\PZX54(P^)7CC)7}$',
  'EICAR-STANDARD-',
  'ANTIVIRUS-TEST-FILE!',
  '$H+H*',
].join('');

async function* text(value: string): AsyncGenerator<Uint8Array> {
  yield await Promise.resolve(new TextEncoder().encode(value));
}

/** Whether the engine refuses the test virus by its name and passes a clean text. */
export async function selfTest(engine: Engine): Promise<boolean> {
  const signal = AbortSignal.timeout(SELF_TEST_MS);
  try {
    const virus = await engine.judge(text(TEST_VIRUS), signal);
    const clean = await engine.judge(text('A clean text.\n'), signal);
    return virus.kind === 'found' && /eicar/iu.test(virus.name) && clean.kind === 'clean';
  } catch {
    return false;
  }
}

// oxlint-disable-next-line max-lines-per-function -- one scanner keeps its heartbeat, self-test and claim gate together
export function createFileScanner(options: FileScannerOptions): FileScanner {
  const { businesses, database, engine, source, say, ping, now = Date.now } = options;
  let checkedAt = Number.NEGATIVE_INFINITY;
  let testedAt = Number.NEGATIVE_INFINITY;
  let tested: string | undefined;
  let version: EngineVersion | undefined;
  let pingAt = Number.NEGATIVE_INFINITY;
  let state = '';
  const became = (next: string): void => {
    if (next !== state) say(next);
    state = next;
  };
  const fresh = (at: Date): boolean => {
    const age = now() - at.getTime();
    return age >= 0 && age < OLDEST_MS;
  };

  const proven = (): boolean =>
    version !== undefined && tested !== undefined && fresh(version.signaturesAt);

  /** The self-test when it is due: whether it passed, or null when it was not. */
  async function testDue(name: string): Promise<boolean | null> {
    if (tested === name && now() - testedAt < TEST_MS) return null;
    const passed = await selfTest(engine);
    tested = passed ? name : undefined;
    testedAt = now();
    return passed;
  }

  async function check(): Promise<boolean> {
    if (now() - checkedAt >= BEAT_MS) {
      checkedAt = now();
      version = await engine.version();
      if (version === undefined) {
        tested = undefined;
        became('the engine does not answer: no file is taken');
        return false;
      }
      const passed = await testDue(version.name);
      try {
        await database.beat(version, passed);
      } catch (error) {
        // The database did not keep this test's answer: it is made again at the next heartbeat,
        // and nothing is claimed before.
        tested = undefined;
        throw error;
      }
      if (tested === undefined) became('the self-test failed: no file is taken');
      else if (fresh(version.signaturesAt)) became('ready');
      else became('the signatures are out of date: no file is taken');
    }
    return proven();
  }

  function tellWatcher(): void {
    if (ping === undefined || !proven() || now() < pingAt) return;
    pingAt = now() + PING_AGAIN_MS;
    const missed = (how: string): void => say(`the watcher was not reached (${how})`);
    ping().then(
      (how) => {
        if (how === 'sent') pingAt = now() + PING_MS;
        else if (how !== 'not set') missed(how);
        return how;
      },
      () => missed('failed'),
    );
  }

  async function one(business: string): Promise<boolean> {
    if (!(await check()) || version === undefined) return false;
    // As they were before the scan: signatures loaded during it can only be newer.
    const loaded = version;
    const claimed = await database.claim(business);
    if (claimed === undefined) return false;
    const outcome = await scanFile(claimed, { source, engine });
    if (outcome.kind === 'deferred' && outcome.reason === 'engine_gone') {
      tested = undefined;
      checkedAt = Number.NEGATIVE_INFINITY;
    }
    const kept = await database.settle(business, claimed, outcome, loaded);
    const word = outcome.kind === 'clean' ? 'clean' : `${outcome.kind}, ${outcome.reason}`;
    say(`scan ${claimed.scan}: ${word}${kept ? '' : ' (not kept: the claim no longer stood)'}`);
    return true;
  }

  return {
    check,
    round: async () => {
      let found = false;
      let failure: unknown;
      for (const business of businesses) {
        try {
          // oxlint-disable-next-line no-await-in-loop -- one file at a time
          if (await one(business)) found = true;
        } catch (error) {
          // One business's failure does not keep the next one's files waiting.
          failure ??= error;
        }
      }
      if (failure !== undefined) throw failure;
      tellWatcher();
      return found;
    },
  };
}
