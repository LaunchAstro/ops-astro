// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: #2535: time.mine answers the caller's own time entries in one window across every task, a running timer as running; an entry on a task the caller can no longer read, or a purged task's detached entry, keeps its minutes and carries no task (no title, key or id); an outsider reads a shared task's title but never its key; another person's and another business's entries are never in it, the window is half-open, and a caller holding no grant is refused
//
// #2535: `time.mine`, the caller's own time entries in one window, across
// every task. It names only the caller's person in the caller's business, so
// another person's entries and another business's are never in it (another
// person's time is never sent, RS-VAULT-9). Each entry carries its task's id,
// key and title only while the caller may still read that task, judged in the
// statement that reads it; an entry on a task they can no longer read, or on
// a purged one (ORCH58, detached), keeps its minutes and carries no task at
// all: no title, no key and no id. A person outside the business reads the
// title the share shows them and never the key, which is not a shared field.
//
// Each case reads its own week in the past, where it places its own entries,
// so the cases share one world and never see each other's rows.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { enrol, grantTo, shareWithClient } from './fixture.ts';
import { isCommandRefusal } from '../../packages/core-commands/src/commands/refusal.ts';
import { revokeGrant } from '../../packages/core-records/src/authority/grants.ts';
import {
  CANARY,
  entryIdOf,
  outcomeOf,
  timeWorld,
  withTimerCleanup,
  type TimeWorld,
} from './time-world.ts';
import { entriesOf, idsOf, into, logAt, mine, place, rowAt, week } from './time-mine-world.ts';

const serverUrl = databaseUrlFromEnvironment();

if (serverUrl === undefined) {
  console.warn(
    'time-mine-read: DATABASE_URL is unset, so nothing below ran and nothing is proved.',
  );
}

let w: TimeWorld;

beforeAll(async () => {
  if (serverUrl !== undefined) w = await timeWorld('tmr');
}, 180_000);

afterAll(async () => {
  await w?.db.drop();
});

describe.skipIf(serverUrl === undefined)('time.mine answers the own week', () => {
  it(
    'answers each own entry with its task, a running timer as running, and nobody else’s',
    withTimerCleanup(
      () => w,
      async () => {
        const span = week(0);
        const task = await w.fresh(w.alpha, w.ada, CANARY);
        const note = 'drafted the brief';
        const logged = await logAt(w, w.alpha, w.ada, task, into(span, 1), {
          duration: '1h 30m',
          note,
        });
        const running = entryIdOf(
          await w.as(w.alpha, w.ada, { command: 'time.start', taskId: task }),
        );
        await place(w, running, into(span, 3));
        // Noah's entry on the same task, in the same week, is his alone.
        const noahs = await logAt(w, w.alpha, w.noah, task, into(span, 2));

        const seen = await mine(w, w.alpha, w.ada, span);
        const [first, second] = entriesOf(seen.answer);
        expect(idsOf(seen.answer)).toStrictEqual([logged, running]);
        expect(first).toStrictEqual({
          id: logged,
          startedAt: into(span, 1).toISOString(),
          endedAt: into(span, 2.5).toISOString(),
          minutes: 90,
          note,
          source: 'log',
          running: false,
          task: { id: task, key: expect.any(String), title: CANARY },
        });
        expect(second).toMatchObject({ id: running, endedAt: null, minutes: null, running: true });
        expect(second?.task).toMatchObject({ id: task, title: CANARY });
        for (const marker of [noahs, w.noah.personId]) expect(seen.body).not.toContain(marker);
        // Noah sees his and not Ada's.
        const his = await mine(w, w.alpha, w.noah, span);
        expect(idsOf(his.answer)).toStrictEqual([noahs]);
        for (const marker of [logged, running]) expect(his.body).not.toContain(marker);
      },
    ),
  );
});

describe.skipIf(serverUrl === undefined)('time.mine keeps to its window', () => {
  it('reads from since, up to and not including until, and leaves out a deleted entry', async () => {
    const span = week(1);
    const task = await w.fresh(w.alpha, w.ada, `${CANARY}-bounds`);
    const second = 1000;
    const before = await logAt(w, w.alpha, w.ada, task, new Date(span.since.getTime() - second));
    const atStart = await logAt(w, w.alpha, w.ada, task, span.since);
    const gone = await logAt(w, w.alpha, w.ada, task, into(span, 1));
    const lastSecond = await logAt(
      w,
      w.alpha,
      w.ada,
      task,
      new Date(span.until.getTime() - second),
    );
    const atEnd = await logAt(w, w.alpha, w.ada, task, span.until);
    expect(
      outcomeOf(await w.as(w.alpha, w.ada, { command: 'time.delete', entryId: gone })),
    ).toStrictEqual({ applied: true });
    const seen = await mine(w, w.alpha, w.ada, span);
    expect(idsOf(seen.answer)).toStrictEqual([atStart, lastSecond]);
    for (const marker of [before, gone, atEnd]) expect(seen.body).not.toContain(marker);
  });
});

describe.skipIf(serverUrl === undefined)('time.mine after task:read is lost', () => {
  it('an entry on a task the reader can no longer read keeps its minutes and carries no task', async () => {
    const span = week(2);
    const lost = await w.fresh(w.alpha, w.ada, `${CANARY}-lost`);
    const kept = await w.fresh(w.alpha, w.ada, `${CANARY}-kept`);
    // The client reader holds one record's read each, then loses the first.
    const lostGrant = await w.db.app.withBusiness(
      w.alpha,
      async (tx) => await grantTo(tx, w.clientA, 'read', { kind: 'record', id: lost }),
    );
    await w.db.app.withBusiness(w.alpha, async (tx) => {
      await grantTo(tx, w.clientA, 'read', { kind: 'record', id: kept });
    });
    const onLost = await logAt(w, w.alpha, w.clientA, lost, into(span, 1), { duration: '20m' });
    const onKept = await logAt(w, w.alpha, w.clientA, kept, into(span, 2));
    await w.db.app.withBusiness(w.alpha, async (tx) => {
      await revokeGrant(tx, lostGrant);
    });

    const seen = await mine(w, w.alpha, w.clientA, span);
    const entries = entriesOf(seen.answer);
    expect(entries.map((each) => [each.id, each.minutes, each.task?.id ?? null])).toStrictEqual([
      [onLost, 20, null],
      [onKept, 30, kept],
    ]);
    expect(entries[0]?.task).toBeNull();
    expect(entries[1]?.task?.title).toBe(`${CANARY}-kept`);
    // Nothing of the lost task is sent: not its title, and not its id.
    for (const marker of [`${CANARY}-lost`, lost]) expect(seen.body).not.toContain(marker);
  });
});

describe.skipIf(serverUrl === undefined)('time.mine after a purge', () => {
  it('a purged task’s detached entry keeps its minutes and carries no task', async () => {
    const span = week(3);
    const task = await w.fresh(w.alpha, w.ada, `${CANARY}-purged`);
    const entry = await logAt(w, w.alpha, w.ada, task, into(span, 1), { duration: '45m' });
    // The purge detaches the entry from its task rather than deleting it (ORCH58).
    await w.db.admin.execute(`update public.time_entries set task_id = null where id = $1`, [
      entry,
    ]);
    const seen = await mine(w, w.alpha, w.ada, span);
    expect(entriesOf(seen.answer)).toStrictEqual([
      expect.objectContaining({ id: entry, minutes: 45, task: null }),
    ]);
    expect(seen.body).not.toContain(task);
  });
});

describe.skipIf(serverUrl === undefined)('time.mine after a task goes to the bin', () => {
  it('an entry on a deleted task, still attached, keeps its minutes and carries no task', async () => {
    const span = week(7);
    const binned = await w.fresh(w.alpha, w.ada, `${CANARY}-binned`);
    const entry = await logAt(w, w.alpha, w.ada, binned, into(span, 1), { duration: '15m' });
    const [row] = await w.db.admin.execute<{ readonly revision: string }>(
      `select revision::text as revision from public.records where business_id = $1 and id = $2`,
      [w.alpha, binned],
    );
    // Binning asks task:decide, which the time world does not grant; Ada gets it on
    // this record alone. She still holds read on it: only the deletion hides it.
    await w.db.app.withBusiness(w.alpha, async (tx) => {
      await grantTo(tx, w.ada, 'decide', { kind: 'record', id: binned });
    });
    expect(
      outcomeOf(
        await w.as(w.alpha, w.ada, {
          command: 'task.delete',
          recordId: binned,
          expectedRevision: Number(row?.revision),
        }),
      ),
    ).toStrictEqual({ applied: true });
    const attached = await w.db.admin.execute<{ readonly task: string | null }>(
      `select task_id::text as task from public.time_entries where id = $1`,
      [entry],
    );
    expect(attached.map((left) => left.task)).toStrictEqual([binned]);

    const seen = await mine(w, w.alpha, w.ada, span);
    expect(entriesOf(seen.answer)).toStrictEqual([
      expect.objectContaining({ id: entry, minutes: 15, task: null }),
    ]);
    for (const marker of [`${CANARY}-binned`, binned]) expect(seen.body).not.toContain(marker);
  });
});

describe.skipIf(serverUrl === undefined)('time.mine for a person outside the business', () => {
  it('reads the shared task’s title, never its key, and nothing of a task not shared', async () => {
    const span = week(4);
    const shared = await w.fresh(w.alpha, w.ada, `${CANARY}-shared`);
    const unshared = await w.fresh(w.alpha, w.ada, `${CANARY}-unshared`);
    await w.db.app.withBusiness(w.alpha, async (tx) => {
      await grantTo(tx, w.ada, 'share');
    });
    const outsider = await shareWithClient(w.db.app, w.alpha, w.ada, shared);
    // An outsider holds no `time:write`; their entries are written as rows.
    const onShared = await rowAt(w, w.alpha, outsider, shared, into(span, 1));
    const onUnshared = await rowAt(w, w.alpha, outsider, unshared, into(span, 2));

    const seen = await mine(w, w.alpha, outsider, span);
    const entries = entriesOf(seen.answer);
    expect(idsOf(seen.answer)).toStrictEqual([onShared, onUnshared]);
    expect(entries[0]?.task).toStrictEqual({ id: shared, key: null, title: `${CANARY}-shared` });
    expect(entries[1]?.task).toBeNull();
    for (const marker of [`${CANARY}-unshared`, unshared]) expect(seen.body).not.toContain(marker);
  });
});

describe.skipIf(serverUrl === undefined)('time.mine crosses no business', () => {
  it('another business’s entries are never in it, read from either side', async () => {
    const span = week(5);
    const ours = await w.fresh(w.alpha, w.ada, `${CANARY}-alpha`);
    const theirs = await w.fresh(w.bravo, w.bravoOwner, `${CANARY}-bravo`);
    const adas = await logAt(w, w.alpha, w.ada, ours, into(span, 1));
    const bravos = await logAt(w, w.bravo, w.bravoOwner, theirs, into(span, 1));

    const alpha = await mine(w, w.alpha, w.ada, span);
    expect(idsOf(alpha.answer)).toStrictEqual([adas]);
    for (const marker of [bravos, theirs, `${CANARY}-bravo`])
      expect(alpha.body).not.toContain(marker);
    const bravo = await mine(w, w.bravo, w.bravoOwner, span);
    expect(idsOf(bravo.answer)).toStrictEqual([bravos]);
    for (const marker of [adas, ours, `${CANARY}-alpha`]) expect(bravo.body).not.toContain(marker);
    // Ada holds nothing in bravo: refused there, or answered with nothing of bravo's.
    const across = await mine(w, w.bravo, w.ada, span);
    for (const marker of [bravos, theirs, adas]) expect(across.body).not.toContain(marker);
    if (!isCommandRefusal(across.answer as never)) expect(entriesOf(across.answer)).toEqual([]);
  });
});

describe.skipIf(serverUrl === undefined)('time.mine without a grant', () => {
  it('a person holding no grant at all is refused, and sent nothing', async () => {
    const nobody = await enrol(w.db.app, w.alpha, 'no-grant');
    const seen = await mine(w, w.alpha, nobody, week(6));
    expect(isCommandRefusal(seen.answer as never)).toBe(true);
    expect(seen.body).not.toContain('entries');
  });
});
