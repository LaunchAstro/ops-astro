// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite conformance: Xero contact id race attack (#2643), schedules beyond the races suite, each step seen in pg_stat_activity: three setters of one ContactID; a loser whose retry meets a second holder (refused, never a raw 23505); a swap; a clear racing a set; one id in two businesses; two sets of one client chaining in their own order; one operation id sent twice; a revoke, an archive and a lapsed step-up meeting a waiting set; a record erasure racing a set, in either order (#2689); in the reversed order the client has an edited fact, so the record delete is refused by the Xero key alone and the field history it would cascade (#2681) is kept.
/* eslint-disable max-lines-per-function, max-lines -- each attack is one schedule, its steps in order */
//
// #2643 race attack (a fresh agent's, not the builder's): schedules the hardened
// proofs in `xero-contact-id-races.test.ts` do not try. Each racer runs on a
// pool of its own; every step of a schedule is seen in `pg_stat_activity`
// (a backend waiting on a named holder), never assumed after a sleep.
// Every name and id is made up.

import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { describe, expect, it } from 'vitest';
import { connect, type Database } from '../../packages/core-records/src/index.ts';
import { executeCommand } from '../../packages/core-commands/src/commands/envelope.ts';
import { isCommandRefusal } from '../../packages/core-commands/src/commands/refusal.ts';
import type { VerifiedSubject } from '../../packages/core-records/src/index.ts';
import { serverUrl } from '../acceptance/world.ts';
import { harness, outcome, useClientsWorld } from '../authority/c32-clients-world.ts';
import { enrol, grantTo, WHOLE_BUSINESS } from '../commands/fixture.ts';
import { tokenFor } from '../acceptance/cast.ts';
import { hold, holdRow, latch, waitPast, waiterOf, type Held } from '../support/lock-wait-race.ts';
import { freshClient, getRecord, update } from './client-record-world.ts';
import { atClient, contactId, idChangesOf, setXero, storedIds } from './xero-contact-id-world.ts';

useClientsWorld();

const pool = (): Database => connect(harness.world.db.appUrl);

type Code = string;

/** Any command on `db`, as `presented`: its code (`ok` when applied), or `THREW <code> <constraint>`. */
async function run(
  db: Database,
  presented: VerifiedSubject,
  body: Readonly<Record<string, unknown>>,
  businessId: string = harness.world.alpha,
): Promise<Code> {
  try {
    const result = await executeCommand(db, businessId, presented, 'api', {
      operationId: randomUUID(),
      ...body,
    } as never);
    return isCommandRefusal(result) ? result.code : 'ok';
  } catch (cause) {
    const error = cause as { code?: string; constraint_name?: string; message?: string };
    return `THREW ${error.code ?? ''} ${error.constraint_name ?? error.message ?? ''}`.trim();
  }
}

const setOn = async (
  db: Database,
  presented: VerifiedSubject,
  recordId: string,
  sourceId: string | null,
  operationId: string = randomUUID(),
  businessId: string = harness.world.alpha,
): Promise<Code> =>
  await run(
    db,
    presented,
    { command: 'record.set_external_id', operationId, recordId, sourceSystem: 'xero', sourceId },
    businessId,
  );

/** The pids of this database's backends waiting on a lock `pid` holds, polled until one is. */
async function waitersOf(pid: number, atLeast = 1): Promise<readonly number[]> {
  for (let attempt = 0; attempt < 1_000; attempt += 1) {
    // oxlint-disable-next-line no-await-in-loop -- polls, one look at a time
    const rows = await harness.world.db.admin.execute<{ readonly pid: number }>(
      `select a.pid from pg_stat_activity a
        where a.datname = current_database() and a.wait_event_type = 'Lock'
          and $1::int = any(pg_blocking_pids(a.pid))`,
      [pid],
    );
    if (rows.length >= atLeast) return rows.map((row) => Number(row.pid));
    // oxlint-disable-next-line no-await-in-loop -- polls, one look at a time
    await delay(10);
  }
  throw new Error(`never saw ${atLeast} waiter(s) on ${pid}: the schedule was not established`);
}

/** Waits until `n` backends of this database wait on a lock (a second row waiter waits on the first). */
async function lockWaiters(n: number): Promise<void> {
  for (let attempt = 0; attempt < 1_000; attempt += 1) {
    // oxlint-disable-next-line no-await-in-loop -- polls, one look at a time
    const rows = await harness.world.db.admin.execute<{ readonly n: number }>(
      `select count(*)::int as n from pg_stat_activity
        where datname = current_database() and wait_event_type = 'Lock'`,
    );
    if ((rows[0]?.n ?? 0) >= n) return;
    // oxlint-disable-next-line no-await-in-loop -- polls, one look at a time
    await delay(10);
  }
  throw new Error(`never saw ${n} lock waiters: the schedule was not established`);
}

/** What kind of lock backend `pid` waits for: `advisory`, `transactionid`, `tuple`... */
async function waitingOn(pid: number): Promise<string | undefined> {
  const [row] = await harness.world.db.admin.execute<{ readonly locktype: string }>(
    'select locktype from pg_locks where pid = $1 and not granted',
    [pid],
  );
  return row?.locktype;
}

/** The business's audit chain key, which every audited write takes after its handler. */
const holdChain = async (): Promise<Held> =>
  await hold(harness.world.db, async (execute) => {
    await execute('select pg_advisory_xact_lock(hashtextextended($1, 0))', [
      harness.world.alpha.toLowerCase(),
    ]);
  });

/** `enter`'s door key for one actor's operation id: a request under it waits here first. */
const holdOperation = async (actorId: string, operationId: string): Promise<Held> => {
  const identity = createHash('sha256').update(operationId).digest('hex');
  const key = `operation:${harness.world.alpha.toLowerCase()}:${actorId}:${identity}`;
  return await hold(harness.world.db, async (execute) => {
    await execute('select pg_advisory_xact_lock(hashtextextended($1, 0))', [key]);
  });
};

const holdersOf = async (id: string): Promise<readonly string[]> =>
  (
    await harness.world.db.admin.execute<{ record_id: string }>(
      'select record_id::text from public.record_external_ids where source_id = $1 order by 1',
      [id],
    )
  ).map((row) => row.record_id);

const heldBy = async (recordId: string): Promise<string | null> => {
  const [row] = await harness.world.db.admin.execute<{ source_id: string }>(
    'select source_id from public.record_external_ids where record_id = $1',
    [recordId],
  );
  return row?.source_id ?? null;
};

/** The kept changes, ordered as the table's own index orders them, chain to what it holds. */
async function expectChained(recordId: string): Promise<void> {
  const changes = await idChangesOf(recordId);
  let holds: string | null = null;
  const seen: string[] = [];
  for (const change of changes) {
    seen.push(`${change.from ?? 'null'} -> ${change.to ?? 'null'}`);
    expect(change.from, `history ${seen.join(' | ')}`).toBe(holds);
    holds = change.to;
  }
  expect(await heldBy(recordId)).toBe(holds);
}

const ada = (): VerifiedSubject => harness.world.ada.presented as VerifiedSubject;
const adaActor = (): string => harness.world.ada.actorId as string;

describe.skipIf(serverUrl === undefined)(
  'Xero contact id race attack: one id, many clients',
  () => {
    it('A1: three racers set one ContactID on three clients at once: one lands, two refused, no throw', async () => {
      const { world } = harness;
      const clients = await Promise.all(
        [1, 2, 3].map(async (n) => await freshClient(`Three ${n}`)),
      );
      const id = contactId();
      const pools = clients.map(() => pool());
      const table = await hold(world.db, async (execute) => {
        await execute('lock table public.record_external_ids in share mode');
      });
      try {
        const racing = clients.map(
          async (client, n) => await setOn(pools[n]!, ada(), client.id, id),
        );
        // The first to take the ContactID's key waits on the table; the other two queue on it.
        const [first] = await waitersOf(table.pid);
        await waitersOf(first!, 2);
        await table.letGo();
        const codes = await Promise.all(racing);
        expect(codes.toSorted()).toEqual(['UNIQUE_VALUE_TAKEN', 'UNIQUE_VALUE_TAKEN', 'ok']);
        const winner = clients[codes.indexOf('ok')]!.id;
        expect(await holdersOf(id)).toEqual([winner]);
        const kept = await Promise.all(clients.map(async (client) => await idChangesOf(client.id)));
        expect(kept.map((changes) => changes.length)).toEqual(
          clients.map((client) => (client.id === winner ? 1 : 0)),
        );
      } finally {
        await table.letGo();
        await Promise.all(pools.map(async (db) => await db.close()));
      }
    }, 60_000);

    it('A2: setters of one ContactID queue on its key, not the index: each loser is refused at once, even after the id moves (never a raw 23505)', async () => {
      const one = await freshClient('Move One');
      const two = await freshClient('Move Two');
      const three = await freshClient('Move Three');
      const id = contactId();
      const [pa, pb, pc, pd, pe] = [pool(), pool(), pool(), pool(), pool()];
      let chain: Held | undefined;
      let second: Held | undefined;
      try {
        // 1. A sets the id on client one and parks at the audit chain key, its row written.
        chain = await holdChain();
        const a = setOn(pa, ada(), one.id, id);
        const [aPid] = await waitersOf(chain.pid);
        // 2. B sets it on client two and waits on A at the ContactID's key, before
        //    any check or insert. (Before the fix it waited at the unique index; a
        //    second loss there escaped the envelope's one retry as 23505.)
        const b = setOn(pb, ada(), two.id, id);
        const [bPid] = await waitersOf(aPid!);
        expect(await waitingOn(bPid!)).toBe('advisory');
        // 3. A commits; B reads it and is refused.
        await chain.letGo();
        expect({ a: await a, b: await b }).toEqual({ a: 'ok', b: 'UNIQUE_VALUE_TAKEN' });
        // 4. The id moves: cleared from client one, then D sets it on client three and
        //    parks at the chain key. E sets it on client two and waits on D's key.
        expect(await setOn(pc, ada(), one.id, null)).toBe('ok');
        second = await holdChain();
        const d = setOn(pd, ada(), three.id, id);
        const [dPid] = await waitersOf(second.pid);
        const e = setOn(pe, ada(), two.id, id);
        const [ePid] = await waitersOf(dPid!);
        expect(await waitingOn(ePid!)).toBe('advisory');
        // 5. D commits: E is refused in plain words.
        await second.letGo();
        expect({ d: await d, e: await e }).toEqual({ d: 'ok', e: 'UNIQUE_VALUE_TAKEN' });
      } finally {
        await chain?.letGo();
        await second?.letGo();
        await Promise.all([pa, pb, pc, pd, pe].map(async (db) => await db.close()));
      }
      expect(await holdersOf(id)).toEqual([three.id]);
      expect(await idChangesOf(two.id)).toEqual([]);
    }, 60_000);

    it('A3: a swap at once (one holds X; set one to Y and two to X): X is never on two clients, each history chains', async () => {
      const { world } = harness;
      const one = await freshClient('Swap One');
      const two = await freshClient('Swap Two');
      const x = contactId();
      const y = contactId();
      const [p0, p1, p2] = [pool(), pool(), pool()];
      try {
        expect(await setOn(p0, ada(), one.id, x)).toBe('ok');
        const table = await hold(world.db, async (execute) => {
          await execute('lock table public.record_external_ids in share mode');
        });
        try {
          const moving = setOn(p1, ada(), one.id, y);
          const taking = setOn(p2, ada(), two.id, x);
          await waitersOf(table.pid, 1);
          await table.letGo();
          const codes = { moving: await moving, taking: await taking };
          expect(codes.moving).toBe('ok');
          expect(['ok', 'UNIQUE_VALUE_TAKEN']).toContain(codes.taking);
        } finally {
          await table.letGo();
        }
      } finally {
        await Promise.all([p0, p1, p2].map(async (db) => await db.close()));
      }
      expect((await holdersOf(x)).length).toBeLessThanOrEqual(1);
      expect(await holdersOf(y)).toEqual([one.id]);
      await expectChained(one.id);
      await expectChained(two.id);
    }, 60_000);

    it('A4: a clear of client one races a set of its id on client two: never two holders, no throw', async () => {
      const one = await freshClient('Clear Race One');
      const two = await freshClient('Clear Race Two');
      const x = contactId();
      const [p0, p1, p2] = [pool(), pool(), pool()];
      try {
        expect(await setOn(p0, ada(), one.id, x)).toBe('ok');
        // The clear parks at the chain key with its delete made; the set runs against it.
        const chain = await holdChain();
        try {
          const clearing = setOn(p1, ada(), one.id, null);
          await waitersOf(chain.pid);
          const setting = setOn(p2, ada(), two.id, x);
          // The clear is not committed, so the set's plain check still sees the id on
          // client one: it is refused (set before clear) and parks only to audit that
          // refusal, at the chain key, behind the clear.
          await waitersOf(chain.pid, 2);
          await chain.letGo();
          const codes = { clearing: await clearing, setting: await setting };
          expect(codes).toEqual({ clearing: 'ok', setting: 'UNIQUE_VALUE_TAKEN' });
        } finally {
          await chain.letGo();
        }
      } finally {
        await Promise.all([p0, p1, p2].map(async (db) => await db.close()));
      }
      expect((await holdersOf(x)).length).toBeLessThanOrEqual(1);
      await expectChained(one.id);
      await expectChained(two.id);
    }, 60_000);

    it('A5: one ContactID set at once in alpha and in bravo: both land, each business keeps its own', async () => {
      const { world } = harness;
      const alphaClient = await freshClient('Cross Alpha');
      const maker = await enrol(world.db.app, world.bravo, 'bravo_maker_attack');
      await world.db.app.withBusiness(world.bravo, async (tx) => {
        await grantTo(tx, maker, 'write', WHOLE_BUSINESS, false, 'record');
        await grantTo(tx, maker, 'manage', WHOLE_BUSINESS, false, 'billing');
      });
      const bravoClient = await freshClient(
        'Cross Bravo',
        await tokenFor(maker.presented.subject),
        'bravo',
      );
      const x = contactId();
      const [p1, p2] = [pool(), pool()];
      const table = await hold(world.db, async (execute) => {
        await execute('lock table public.record_external_ids in share mode');
      });
      try {
        const a = setOn(p1, ada(), alphaClient.id, x);
        const b = setOn(p2, maker.presented, bravoClient.id, x, randomUUID(), world.bravo);
        await waitersOf(table.pid, 2);
        await table.letGo();
        expect({ a: await a, b: await b }).toEqual({ a: 'ok', b: 'ok' });
      } finally {
        await table.letGo();
        await Promise.all([p1.close(), p2.close()]);
      }
      expect(await holdersOf(x)).toEqual([alphaClient.id, bravoClient.id].toSorted());
    }, 60_000);
  },
);

describe.skipIf(serverUrl === undefined)('Xero contact id race attack: one client', () => {
  it('A6: set X and set Y on one client at once: both apply in turn, the history chains', async () => {
    const { world } = harness;
    const client = await freshClient('X Y Race');
    const [p1, p2] = [pool(), pool()];
    const held = await holdRow(world.db, 'select id from public.clients where id = $1 for update', [
      client.id,
    ]);
    try {
      const racing = [
        setOn(p1, ada(), client.id, contactId()),
        setOn(p2, ada(), client.id, contactId()),
      ];
      await lockWaiters(2);
      await held.letGo();
      expect(await Promise.all(racing)).toEqual(['ok', 'ok']);
    } finally {
      await held.letGo();
      await Promise.all([p1.close(), p2.close()]);
    }
    await expectChained(client.id);
  }, 60_000);

  it('A7: the set whose transaction began first but reached the client second: the kept history, in its own order, still chains', async () => {
    const client = await freshClient('Late Lock');
    const late = randomUUID();
    const [p1, p2] = [pool(), pool()];
    // B's transaction begins, then waits at enter's door for its operation id.
    const door = await holdOperation(adaActor(), late);
    try {
      const b = setOn(p1, ada(), client.id, contactId(), late);
      await waitersOf(door.pid);
      // A begins after B, and applies and commits first.
      expect(await setOn(p2, ada(), client.id, contactId())).toBe('ok');
      await door.letGo();
      expect(await b).toBe('ok');
    } finally {
      await door.letGo();
      await Promise.all([p1.close(), p2.close()]);
    }
    await expectChained(client.id);
  }, 60_000);

  it('A8: one operation id sent twice at once, same body: one change kept, both answers alike', async () => {
    const client = await freshClient('Replay Race');
    const op = randomUUID();
    const id = contactId();
    const [p1, p2] = [pool(), pool()];
    const door = await holdOperation(adaActor(), op);
    try {
      const racing = [setOn(p1, ada(), client.id, id, op), setOn(p2, ada(), client.id, id, op)];
      await waitersOf(door.pid, 2);
      await door.letGo();
      expect(await Promise.all(racing)).toEqual(['ok', 'ok']);
    } finally {
      await door.letGo();
      await Promise.all([p1.close(), p2.close()]);
    }
    expect(await idChangesOf(client.id)).toHaveLength(1);
    expect(await heldBy(client.id)).toBe(id);
  }, 60_000);

  it('A9: one operation id sent twice at once with different ids: one applies, the other is refused, one change kept', async () => {
    const client = await freshClient('Replay Diff');
    const op = randomUUID();
    const [p1, p2] = [pool(), pool()];
    const door = await holdOperation(adaActor(), op);
    let codes: Code[] = [];
    try {
      const racing = [
        setOn(p1, ada(), client.id, contactId(), op),
        setOn(p2, ada(), client.id, contactId(), op),
      ];
      await waitersOf(door.pid, 2);
      await door.letGo();
      codes = await Promise.all(racing);
    } finally {
      await door.letGo();
      await Promise.all([p1.close(), p2.close()]);
    }
    expect(codes.filter((code) => code === 'ok')).toHaveLength(1);
    expect(codes.some((code) => code.startsWith('THREW'))).toBe(false);
    expect(await idChangesOf(client.id)).toHaveLength(1);
  }, 60_000);
});

/** A fresh person holding billing:manage at `clientId` (party scope); answers the grant id too. */
async function holder(clientId: string, name: string) {
  const { world } = harness;
  const person = await enrol(world.db.app, world.alpha, `${name}_${randomUUID().slice(0, 6)}`);
  const grantId = await world.db.app.withBusiness(
    world.alpha,
    async (tx) => await grantTo(tx, person, 'manage', atClient(clientId), false, 'billing'),
  );
  return { person, grantId: String(grantId) };
}

describe.skipIf(serverUrl === undefined)(
  'Xero contact id race attack: authority lost mid-write',
  () => {
    for (const command of ['access.revoke', 'grant.revoke'] as const) {
      it(`A10 (${command}): Ada revokes the grant on her own connection while the set waits on the client row: the revoke queues behind the set (access lock), so set then revoke, never a write after the revoke`, async () => {
        const { world } = harness;
        const client = await freshClient(`Revoked ${command}`);
        const { person, grantId } = await holder(client.id, 'rex');
        const [p1, revoker, p3] = [pool(), pool(), pool()];
        const held = await holdRow(
          world.db,
          'select id from public.clients where id = $1 for update',
          [client.id],
        );
        let waitsOn: readonly { locktype: string; query: string }[] = [];
        try {
          const setting = setOn(p1, person.presented, client.id, contactId());
          await waiterOf(world.db, held);
          const [setPid] = await waitersOf(held.pid);
          const revoking = run(revoker, ada(), { command, grantId });
          const [revokePid] = await waitersOf(setPid!);
          waitsOn = await world.db.admin.execute<{ locktype: string; query: string }>(
            `select l.locktype, left(a.query, 80) as query from pg_locks l
             join pg_stat_activity a on a.pid = l.pid
            where l.pid = $1 and not l.granted`,
            [revokePid],
          );
          await held.letGo();
          expect({ set: await setting, revoked: await revoking }).toEqual({
            set: 'ok',
            revoked: 'ok',
          });
          // After the revoke, the same person is refused and writes nothing.
          const after = await storedIds();
          expect(await setOn(p3, person.presented, client.id, null)).toBe('SCOPE_NOT_GRANTED');
          expect(await storedIds()).toEqual(after);
        } finally {
          await held.letGo();
          await Promise.all([p1.close(), revoker.close(), p3.close()]);
        }
        expect(waitsOn.map((one) => one.locktype)).toEqual(['advisory']);
      }, 60_000);

      it(`A10b (${command}): the revoke reaches the access lock first and parks before commit; the set waits at its door and is refused, nothing written`, async () => {
        const client = await freshClient(`Revoke First ${command}`);
        const { person, grantId } = await holder(client.id, 'rae');
        const [p1, revoker] = [pool(), pool()];
        const before = await storedIds();
        const chain = await holdChain();
        try {
          // The revoke takes the access lock, rewrites the grant, then parks at the chain key.
          const revoking = run(revoker, ada(), { command, grantId });
          const [revokePid] = await waitersOf(chain.pid);
          const setting = setOn(p1, person.presented, client.id, contactId());
          await waitersOf(revokePid!);
          await chain.letGo();
          expect({ revoked: await revoking, set: await setting }).toEqual({
            revoked: 'ok',
            set: 'SCOPE_NOT_GRANTED',
          });
        } finally {
          await chain.letGo();
          await Promise.all([p1.close(), revoker.close()]);
        }
        expect(await storedIds()).toEqual(before);
      }, 60_000);
    }

    it('A11: the client archived (queued first on its row) while the set waits behind it: refused CLIENT_ARCHIVED, nothing written', async () => {
      const { world } = harness;
      const client = await freshClient('Archived Meanwhile');
      const [p1, p2] = [pool(), pool()];
      const held = await holdRow(
        world.db,
        'select id from public.clients where id = $1 for update',
        [client.id],
      );
      try {
        const archiving = run(p1, ada(), { command: 'client.archive', clientId: client.id });
        await waitersOf(held.pid, 1);
        const setting = setOn(p2, ada(), client.id, contactId());
        // The set queues behind the archive on the client row (a second waiter waits on the first).
        await lockWaiters(2);
        await held.letGo();
        expect({ archived: await archiving, set: await setting }).toEqual({
          archived: 'ok',
          set: 'CLIENT_ARCHIVED',
        });
      } finally {
        await held.letGo();
        await Promise.all([p1.close(), p2.close()]);
      }
      expect(await heldBy(client.id)).toBeNull();
      expect(await idChangesOf(client.id)).toEqual([]);
    }, 60_000);

    it('A12: the money step-up runs out while the set waits on the client row: refused, nothing written', async () => {
      const { world } = harness;
      const client = await freshClient('Stale Step');
      const { person } = await holder(client.id, 'stella');
      const [now] = await world.db.admin.execute<{ now: number }>(
        'select floor(extract(epoch from clock_timestamp()))::int as now',
      );
      // Second factor 59m57s ago: fresh at the door, stale three seconds later.
      const factorAt = Number(now?.now) - 3600 + 3;
      const presented: VerifiedSubject = {
        ...person.presented,
        assurance: { level: 'aal2', signedInAt: factorAt, factorAt },
      } as VerifiedSubject;
      const [deadline] = await world.db.admin.execute<{ at: string }>(
        'select to_timestamp($1::float8)::text as at',
        [factorAt + 3600 + 2],
      );
      const p1 = pool();
      const held = await holdRow(
        world.db,
        'select id from public.clients where id = $1 for update',
        [client.id],
      );
      const before = await storedIds();
      try {
        const setting = setOn(p1, presented, client.id, contactId());
        await waiterOf(world.db, held);
        await waitPast(world.db, String(deadline?.at));
        await held.letGo();
        expect(await setting).toBe('STEP_UP_REQUIRED');
      } finally {
        await held.letGo();
        await p1.close();
      }
      expect(await storedIds()).toEqual(before);
    }, 60_000);
  },
);

// #2689, the director's watch on #2679: a set racing a privacy erasure of the same client record
// (PRIVACY-RUNBOOK, Erasure, step 2) is never a raw 23503, in either order.

interface Erasure {
  /** The erasure's backend, once its transaction has begun. */
  readonly pid: Promise<number>;
  /** Opens once every statement has run, the transaction still open. */
  readonly parked: Promise<void>;
  /** Commit it. */
  readonly letGo: () => void;
  /** `committed`, or `THREW <code> <constraint>` (the transaction rolled back). */
  readonly outcome: Promise<string>;
}

/** The runbook's record erasure as written: the application's connection, the record locked first. */
function erase(db: Database, recordId: string): Erasure {
  const began = latch<number>();
  const parked = latch();
  const go = latch();
  const done = db
    .withBusiness(harness.world.alpha, async (tx) => {
      const [me] = await tx.query<{ readonly pid: number }>('select pg_backend_pid() as pid');
      began.open(Number(me?.pid));
      await tx.query('select 1 from public.records where business_id = $1 and id = $2 for update', [
        tx.businessId,
        recordId,
      ]);
      await tx.query(
        'delete from public.record_unique_values where business_id = $1 and record_id = $2',
        [tx.businessId, recordId],
      );
      await tx.query('select public.delete_record_links($1::uuid[])', [[recordId]]);
      await tx.query('delete from public.records where business_id = $1 and id = $2', [
        tx.businessId,
        recordId,
      ]);
      parked.open();
      await go.promise;
    })
    .then(
      () => 'committed',
      (cause: unknown) => {
        const error = cause as { code?: string; constraint_name?: string; message?: string };
        return `THREW ${error.code ?? ''} ${error.constraint_name ?? error.message ?? ''}`.trim();
      },
    );
  return { pid: began.promise, parked: parked.promise, letGo: () => go.open(), outcome: done };
}

/** What the erasure could take or leave: the record and every row the runbook or a set writes. */
const rowsOf = async (recordId: string): Promise<Record<string, number>> => {
  const [row] = await harness.world.db.admin.execute<Record<string, number>>(
    `select (select count(*)::int from public.records where id = $1) as records,
            (select count(*)::int from public.record_unique_values where record_id = $1) as unique_values,
            (select count(*)::int from public.record_links
              where from_record_id = $1 or to_record_id = $1) as links,
            (select count(*)::int from public.record_external_ids where record_id = $1) as ids,
            (select count(*)::int from public.record_external_id_changes where record_id = $1) as changes,
            (select count(*)::int from public.record_field_changes where record_id = $1) as field_changes`,
    [recordId],
  );
  return row ?? {};
};

/** One edit of the client's billing email, so its record has field history to erase (#2681). */
async function editOnce(
  client: { readonly id: string; readonly revision: number },
  tag: string,
): Promise<void> {
  expect(
    outcome(
      await update(client.id, client.revision, {
        billing_email: `${tag}-${randomUUID().slice(0, 8)}@example.com`,
      }),
    ),
  ).toEqual({ status: 200, code: 'ok' });
  expect((await rowsOf(client.id))['field_changes']).toBe(1);
}

describe.skipIf(serverUrl === undefined)('Xero contact id against a record erasure', () => {
  it('R3b: the erasure first, parked uncommitted; a set over HTTP waits on the record row and is refused NOT_FOUND, nothing orphaned, no 5xx', async () => {
    const client = await freshClient('Erased Meanwhile');
    // An edited fact, so the erasure has field history to take with the record (#2681).
    await editOnce(client, 'erased-meanwhile');
    const eraser = pool();
    const erasure = erase(eraser, client.id);
    try {
      // An erasure that ends before every step has run failed: say how, never wait out the case.
      await Promise.race([
        erasure.parked,
        erasure.outcome.then((ended) => {
          throw new Error(`the erasure ended before its last step: ${ended}`);
        }),
      ]);
      const setting = setXero(client.id, contactId());
      await waitersOf(await erasure.pid);
      erasure.letGo();
      expect(await erasure.outcome).toBe('committed');
      expect(outcome(await setting)).toEqual({ status: 404, code: 'NOT_FOUND' });
    } finally {
      erasure.letGo();
      await erasure.outcome;
      await eraser.close();
    }
    expect(await rowsOf(client.id)).toEqual({
      records: 0,
      unique_values: 0,
      links: 0,
      ids: 0,
      changes: 0,
      field_changes: 0,
    });
    expect(outcome(await getRecord(client.id)).status).toBe(404);
  }, 60_000);

  it('R3b reversed: the set first, parked at the chain key holding the record; the erasure waits on it, then its record delete is refused by the Xero key and changes nothing, the field history it would have taken kept', async () => {
    const client = await freshClient('Set Meanwhile');
    // An edited fact: the erasure's record delete would take this history (#2681), so
    // the refusal is the Xero key's alone, and the rollback keeps the history.
    await editOnce(client, 'set-meanwhile');
    const id = contactId();
    const eraser = pool();
    const chain = await holdChain();
    let erasure: Erasure | undefined;
    let before: Record<string, number> = {};
    try {
      const setting = setXero(client.id, id);
      const [setPid] = await waitersOf(chain.pid);
      erasure = erase(eraser, client.id);
      expect(await waitersOf(setPid!)).toEqual([await erasure.pid]);
      await chain.letGo();
      expect(outcome(await setting)).toEqual({ status: 200, code: 'ok' });
      before = await rowsOf(client.id);
      // A refusal ends the erasure; every step run means it would erase on commit.
      const refused = await Promise.race([
        erasure.outcome,
        erasure.parked.then(() => 'every step ran'),
      ]);
      expect([
        'THREW 23503 record_external_ids_record_fkey',
        'THREW 23503 record_external_id_changes_record_fkey',
      ]).toContain(refused);
    } finally {
      await chain.letGo();
      erasure?.letGo();
      await erasure?.outcome;
      await eraser.close();
    }
    expect(before).toMatchObject({ records: 1, ids: 1, changes: 1, field_changes: 1 });
    expect(await rowsOf(client.id)).toEqual(before);
    expect(await heldBy(client.id)).toBe(id);
    expect(outcome(await getRecord(client.id)).status).toBe(200);
  }, 60_000);
});
