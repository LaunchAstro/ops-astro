// SPDX-License-Identifier: AGPL-3.0-only
//
// The scanner's database side (#4004) on a real database, over a login that is
// a member of `ops_astro_scanner` alone: its rounds land what the functions of
// 20261226030000 allow, and a wrong login stops the start.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { scanDatabase } from '../../apps/file-scanner/database.ts';
import type { Engine } from '../../apps/file-scanner/engine.ts';
import type { StoredObject } from '../../apps/file-scanner/gate.ts';
import { createFileScanner } from '../../apps/file-scanner/scanner.ts';
import {
  connect,
  type AdminConnection,
  type BusinessId,
  type Database,
} from '../../packages/core-records/src/tenancy/database.ts';
import {
  chunksOf,
  digestOf,
  engineSaying,
  FILE,
  storedFile,
  TAG,
} from '../custody/file-scanner-world.ts';
import { openScanWorld, type ScanWorld, type Tenant } from './file-scan-world.ts';

let world: ScanWorld;
let login: Database;
let database: ReturnType<typeof scanDatabase>;

/** The scanner's connection as the wrapper's handle: each call in a transaction of its own. */
const over = (connection: AdminConnection): Pick<Database, 'withBusiness'> => ({
  withBusiness: async (businessId, run) =>
    await connection.transaction(
      async (execute) => await run({ businessId, query: execute } as never),
    ),
});

beforeAll(async () => {
  world = await openScanWorld('file_scanner');
  login = connect(world.db.appUrl);
  database = scanDatabase(over(world.scanner), [world.alpha.business]);
});
afterAll(async () => {
  await login?.close();
  await world?.close();
});
beforeEach(async () => {
  // Only the case's own file is due.
  await world.db.admin.execute(
    `update public.file_scans set next_at = 'infinity' where state in ('waiting', 'claimed')`,
  );
});

/** What the made-up store holds, by object key. */
const stored = new Map<string, Uint8Array>();

/** A waiting reference for these very bytes, by the way the application takes. */
async function waitingFile(
  file: Uint8Array = FILE,
  held: Uint8Array = file,
  of: Tenant = world.alpha,
): Promise<string> {
  const { business, client, person, actor } = of;
  const [id, object] = [randomUUID(), randomUUID()];
  const key = [business, client, id, object].join('/');
  stored.set(key, held);
  await world.db.app.withBusiness(business as BusinessId, async (tx) => {
    await tx.query(
      `insert into public.client_references
         (business_id, id, client_id, uploaded_by_person_id, uploaded_by_actor_id, original_name,
          declared_type, declared_bytes, declared_digest, object_id, object_key, part_bytes)
       values ($1, $2, $3, $4, $5, 'made-up.pdf', 'application/pdf', $6, $7, $8, $9, 64)`,
      [business, id, client, person, actor, file.byteLength, digestOf(file), object, key],
    );
    await tx.query(
      'update public.client_references set upload_id = $3 where business_id = $1 and id = $2',
      [business, id, `upload-${id}`],
    );
    await tx.query(
      `update public.client_references set status = 'waiting' where business_id = $1 and id = $2`,
      [business, id],
    );
  });
  return id;
}
const stateOf = async (reference: string) => {
  const [row] = await world.db.admin.execute<Record<string, unknown>>(
    `select r.status, r.refusal, s.state, s.seen_tag, s.engine, s.attempts, s.absences,
            s.next_at > clock_timestamp() + interval '50 seconds' as later
       from public.client_references r
       join public.file_scans s on s.business_id = r.business_id and s.reference_id = r.id
      where r.id = $1`,
    [reference],
  );
  return row;
};
const dueNow = async (reference: string): Promise<void> => {
  await world.db.admin.execute(
    `update public.file_scans set next_at = '-infinity' where reference_id = $1`,
    [reference],
  );
};

const isTest = (text: string): boolean => text.includes('ANTIVIRUS-TEST-FILE');
const sound: Engine = engineSaying((text) => (isTest(text) ? { found: 'Eicar' } : 'clean'));
const fromStore = (key: string): StoredObject => storedFile(stored.get(key));
const scannerOver = (engine: Engine, open: (key: string) => StoredObject = fromStore) =>
  createFileScanner({
    businesses: [world.alpha.business],
    database,
    engine,
    source: { open: async (key) => await Promise.resolve(open(key)) },
    say: () => {},
  });

describe("the scanner's login", () => {
  it('is taken when it has its one group, and refused when it is another', async () => {
    expect(await database.loginProblem()).toBeUndefined();
    const wrong = scanDatabase(login, [world.alpha.business]);
    expect(await wrong.loginProblem()).toContain('DATABASE_FILE_SCANNER_URL');
  });
});

describe('a round of two businesses', () => {
  it.each(['claim', 'settle'] as const)(
    "lands the next one's file though the first one's %s fails, and then says so",
    async (call) => {
      const businesses = [world.alpha.business, world.bravo.business];
      const both = scanDatabase(over(world.scanner), businesses);
      const failure = new Error('made-up failure');
      const failing = async (business: string, run: () => Promise<unknown>): Promise<unknown> => {
        if (business === world.alpha.business) throw failure;
        return await run();
      };
      const first = await waitingFile();
      const next = await waitingFile(FILE, FILE, world.bravo);
      const scanner = createFileScanner({
        businesses,
        database: {
          ...both,
          [call]: async (business: string, ...rest: unknown[]) =>
            await failing(
              business,
              async () => await Reflect.apply(both[call], both, [business, ...rest]),
            ),
        },
        engine: sound,
        source: { open: async (key) => await Promise.resolve(fromStore(key)) },
        say: () => {},
      });
      await expect(scanner.round()).rejects.toBe(failure);
      expect(await stateOf(next)).toMatchObject({ status: 'ready', state: 'clean' });
      expect(await stateOf(first)).toMatchObject({
        status: 'waiting',
        state: call === 'claim' ? 'waiting' : 'claimed',
      });
    },
  );
});

const broken = (): StoredObject => ({ kind: 'object', tag: TAG, body: chunksOf(FILE, true) });

// oxlint-disable-next-line max-lines-per-function -- the cases share one database world
describe('a round on the database', () => {
  it('beats, and lands a clean file once with its tag and engine', async () => {
    const reference = await waitingFile();
    expect(await scannerOver(sound).round()).toBe(true);
    expect(await stateOf(reference)).toMatchObject({
      status: 'ready',
      state: 'clean',
      seen_tag: TAG,
      engine: 'ClamAV 1.4.7/27862',
    });
    const [beat] = await world.db.admin.execute<Record<string, unknown>>(
      `select self_test_good, engine, seen_at > clock_timestamp() - interval '1 minute' as now
         from ops.file_scanner`,
    );
    expect(beat).toEqual({ self_test_good: true, engine: 'ClamAV 1.4.7/27862', now: true });
  });

  it.each([
    ['virus', { found: 'Win.Test.EICAR_HDB-1' }, FILE],
    ['unreadable', { found: 'Heuristics.Encrypted.PDF' }, FILE],
    ['mismatch', 'clean', new Uint8Array(FILE).fill(7)],
    ['mismatch', 'clean', new Uint8Array([...FILE, 1])],
  ] as const)('refuses a file as %s', async (refusal, said, held) => {
    const reference = await waitingFile(FILE, held);
    const engine = engineSaying((text) => {
      if (isTest(text)) return { found: 'Eicar' };
      return text.startsWith('A clean text') ? 'clean' : said;
    });
    await scannerOver(engine).round();
    expect(await stateOf(reference)).toMatchObject({ status: 'refused', refusal });
  });

  it('lands nothing under a lapsed claim, and scans the file again to one verdict', async () => {
    const reference = await waitingFile();
    const stopped = await database.claim(world.alpha.business);
    await dueNow(reference);
    await scannerOver(sound).round();
    const landed = await stateOf(reference);
    expect(landed).toMatchObject({ status: 'ready', attempts: 2 });
    if (stopped === undefined) throw new Error('nothing was due');
    const late = await database.settle(
      world.alpha.business,
      stopped,
      {
        kind: 'refused',
        reason: 'virus',
        seenBytes: FILE.byteLength,
        seenDigest: digestOf(FILE),
        seenTag: TAG,
      },
      { name: 'late', signaturesAt: new Date() },
    );
    expect(late).toBe(false);
    expect(await stateOf(reference)).toEqual(landed);
  });

  it('ends an object absent five times as missing', async () => {
    const reference = await waitingFile();
    const scanner = scannerOver(sound, () => ({ kind: 'absent' }));
    for (let time = 1; time <= 5; time += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one try after another
      expect(await stateOf(reference)).toMatchObject({ status: 'waiting', absences: time - 1 });
      // oxlint-disable-next-line no-await-in-loop -- one try after another
      await dueNow(reference);
      // oxlint-disable-next-line no-await-in-loop -- one try after another
      await scanner.round();
    }
    expect(await stateOf(reference)).toMatchObject({ status: 'refused', refusal: 'missing' });
  });

  it('puts off a file that always runs out of time, and scans the next one meanwhile', async () => {
    const slow = await waitingFile(new TextEncoder().encode('slow, made up'));
    const engine = engineSaying((text) => {
      if (isTest(text)) return { found: 'Eicar' };
      return text.startsWith('slow')
        ? { found: 'Heuristics.Limits.Exceeded.MaxScanTime' }
        : 'clean';
    });
    const scanner = scannerOver(engine);
    expect(await scanner.round()).toBe(true);
    const next = await waitingFile();
    expect(await scanner.round()).toBe(true);
    expect(await scanner.round(), 'the slow file is not due yet').toBe(false);
    expect(await stateOf(next)).toMatchObject({ status: 'ready' });
    expect(await stateOf(slow)).toMatchObject({ status: 'waiting', attempts: 1, later: true });
  });

  it('defers a body that breaks off, to be tried again', async () => {
    const reference = await waitingFile();
    await scannerOver(sound, broken).round();
    expect(await stateOf(reference)).toMatchObject({
      status: 'waiting',
      state: 'waiting',
      absences: 0,
      later: true,
    });
  });
});
