// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite conformance: its reason is in tests/db/suites-history.json
//
// FR1-JSONB continuation (final review round 1, the lead's rulings on the
// first handback's proposals).
//
// 1. A direct `executeCommand` caller with a non-finite number still leaves
//    its `failed` event: the fallback no longer takes a digest that throws.
// 2. `registerAttempt` stores a result every writer hands it, so a refusal
//    name holding NUL or an unpaired surrogate cannot fault the register.
// 3. A field value the `data` jsonb cannot hold (NUL anywhere in a json
//    field, an unpaired surrogate in a text or json field) is refused
//    `FIELD_VALUE_INVALID` with its refused row, not raised on.
// 4. A deadlock victim (40P01) is retried once in a fresh transaction, as a
//    lost race is, rather than answered as an outage.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { insertBusiness } from '../identity/fixture.ts';
import {
  createFreshDatabase,
  databaseUrlFromEnvironment,
  type FreshDatabase,
} from '../support/fresh-database.ts';
import { hold, waiterOf } from '../support/lock-wait-race.ts';
import { deadlocksBroken, deadlocksPast, waitingOn } from '../support/lock-waits.ts';
import { enrol, grantTo, installSpine, type Member } from './fixture.ts';
import { executeCommand } from '../../packages/core-commands/src/commands/envelope.ts';
import {
  isCommandRefusal,
  refuseCommand,
} from '../../packages/core-commands/src/commands/refusal.ts';
import { registerAttempt } from '../../packages/core-commands/src/commands/register-store.ts';
import type { InstalledTaskSpine } from '../../packages/core-records/src/tasks/install.ts';

const serverUrl = databaseUrlFromEnvironment();

const NUL = String.fromCodePoint(0);
const LONE = String.fromCodePoint(0xdc00);

describe.skipIf(serverUrl === undefined)('continuation', () => {
  let db: FreshDatabase;
  let business: string;
  let worker: Member;
  let spine: InstalledTaskSpine;

  const audit = async (operationId: string) =>
    await db.admin.execute<{ readonly outcome: string; readonly refusal_code: string | null }>(
      `select outcome, refusal_code from public.audit_events
        where business_id = $1 and operation_id = $2 order by seq`,
      [business, operationId],
    );

  const create = async (operationId: string, fields: Record<string, unknown>, extra = {}) =>
    await executeCommand(db.app, business, worker.presented, 'api', {
      command: 'task.create',
      operationId,
      fields,
      ...extra,
    } as never);

  beforeAll(async () => {
    db = await createFreshDatabase({ part: 'fr1_jsonb_cont' });
    business = await insertBusiness(db.app, 'jsonbcont');
    spine = await installSpine(db.app, business);
    worker = await enrol(db.app, business, 'worker');
    await db.app.withBusiness(business, async (tx) => {
      await grantTo(tx, worker, 'write');
      await grantTo(tx, worker, 'read');
    });
    // A json-typed field, as a preset's `create_unslotted_field` installs one.
    await db.admin.execute(
      `insert into public.field_defs
         (business_id, id, record_type_id, key, label, value_type, slot, write_mode,
          visibility_class, searchable, unique_value, origin)
       values ($1, $2, $3, 'meta', 'Meta', 'json', null, 'generic', 'internal', false, false, 'preset')`,
      [business, randomUUID(), spine.taskTypeId],
    );
  }, 60_000);

  afterAll(async () => {
    await db?.drop();
  });

  it('1: a non-finite number from a direct caller faults and still writes its failed event', async () => {
    const operationId = `op-inf-${randomUUID()}`;
    await expect(
      create(operationId, { title: 'x' }, { n: Number.POSITIVE_INFINITY }),
    ).rejects.toThrow();
    const rows = await db.admin.execute<{ readonly n: string }>(
      `select count(*)::text as n from public.audit_events
        where business_id = $1 and outcome = 'failed' and command = 'task.create'
          and operation_id = $2`,
      [business, operationId],
    );
    expect(rows[0]?.n).toBe('1');
  });

  it('2: registerAttempt stores a refusal whose name holds NUL or an unpaired surrogate', async () => {
    const operationId = `op-reg-${randomUUID()}`;
    await db.app.withBusiness(business, async (tx) => {
      await registerAttempt(tx, {
        operationId,
        command: 'task.create',
        actorId: worker.actorId,
        digest: '0'.repeat(64),
        result: refuseCommand('FIELD_UNKNOWN', [`a${NUL}`, `b${LONE}`], []),
        recordId: null,
      });
    });
    const rows = await db.admin.execute<{ readonly result: { readonly names: string[] } }>(
      `select result from public.operations where business_id = $1 and operation_id = $2`,
      [business, operationId],
    );
    expect(rows[0]?.result.names).toStrictEqual(['a\\u0000', 'b\\udc00']);
  });

  for (const [label, fields] of [
    ['an unpaired surrogate in a text field', { title: `a${LONE}` }],
    ['NUL inside a json field', { title: 'x', meta: { note: `a${NUL}b` } }],
    ['an unpaired surrogate as a json key', { title: 'x', meta: { [`k${LONE}`]: 1 } }],
  ] as const) {
    it(`3: ${label} is refused FIELD_VALUE_INVALID with its refused row`, async () => {
      const operationId = `op-val-${randomUUID()}`;
      const outcome = await create(operationId, fields);
      expect(isCommandRefusal(outcome) && outcome.code).toBe('FIELD_VALUE_INVALID');
      expect(await audit(operationId)).toEqual([
        { outcome: 'refused', refusal_code: 'FIELD_VALUE_INVALID' },
      ]);
    });
  }

  it('3: a well-formed json value and a paired surrogate are still accepted', async () => {
    const outcome = await create(`op-ok-${randomUUID()}`, {
      title: 'emoji \u{1F600}',
      meta: { note: 'fine', list: [1, 'two'] },
    });
    expect(isCommandRefusal(outcome)).toBe(false);
  });

  /**
   * Runs `write`, a command on `recordId`, into a deadlock that cancels it. The
   * server cancels the side whose check finds the cycle, and each wait is checked
   * once, `deadlock_timeout` after it began. Two holders share the row, and the
   * command waits on them in turn: when the first lets go, its wait on the second
   * begins, and closes the cycle, however slow the machine is.
   */
  const inADeadlockItLoses = async <T>(recordId: string, write: () => Promise<T>) => {
    const row = `select id from public.records where id = $1 for share`;
    const first = await hold(db, async (execute) => {
      await execute(row, [recordId]);
    });
    const blocker = await hold(
      db,
      async (execute) => {
        // The blocker must not be the one the detector picks, so it waits longest.
        await execute(`set local deadlock_timeout = '30s'`);
        await execute(row, [recordId]);
      },
      // Its wait on the command: the command's grants read holds a lock this conflicts with.
      async (execute) => await execute('lock table public.grants in access exclusive mode'),
    );
    const command = write().catch((cause: unknown) => ({ threw: String(cause) }));
    let blocking: Promise<unknown> | undefined;
    try {
      // The command has read its grants and now waits on the row.
      await waiterOf(db, first);
      blocking = blocker.letGo();
      await waitingOn(db.admin, 'relation', 'lock table public.grants');
    } finally {
      await first.letGo();
      // Throws if the blocker was the side cancelled.
      await (blocking ?? blocker.letGo());
    }
    return await command;
  };

  it('4: a deadlock victim is retried once and the command applies', async () => {
    const made = await create(`op-dl-${randomUUID()}`, { title: 'deadlock target' });
    if (isCommandRefusal(made)) throw new Error(made.code);
    const operationId = `op-dl-${randomUUID()}`;
    const before = await deadlocksBroken(db.admin);

    const outcome = await inADeadlockItLoses(
      String(made.recordId),
      async () =>
        await executeCommand(db.app, business, worker.presented, 'api', {
          command: 'task.update',
          operationId,
          recordId: String(made.recordId),
          expectedRevision: Number(made.revision),
          fields: { title: 'after the deadlock' },
        }),
    );
    expect(
      'threw' in outcome ? outcome.threw : isCommandRefusal(outcome) ? outcome.code : 'applied',
    ).toBe('applied');
    expect(await deadlocksPast(db.admin, before)).toBeGreaterThan(before);
    expect(await audit(operationId)).toEqual([{ outcome: 'applied', refusal_code: null }]);
  }, 30_000);
});
