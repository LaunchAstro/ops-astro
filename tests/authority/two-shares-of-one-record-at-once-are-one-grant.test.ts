// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: Share idempotency race (#825): two callers sharing one record with one person at once both get the one live read grant; the second waits for the first to end, writes its own if that rolled back, and a share with another person never waits.
//
// Sharing a record with somebody it is already shared with answers the share
// that stands (`issueShare`). Two callers at the same moment each saw none
// standing and each wrote one, so the same share had two ids (#825). The
// second now waits for the first to end, and reads what it left.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { insertBusiness } from '../identity/fixture.ts';
import {
  createFreshDatabase,
  databaseUrlFromEnvironment,
  type FreshDatabase,
} from '../support/fresh-database.ts';
import { hold, revokedOrBehindHolder } from '../support/lock-waits.ts';
import { enrol, grantTo, installSpine, type Member } from '../commands/fixture.ts';
import { executeCommand } from '../../packages/core-commands/src/commands/envelope.ts';
import { isCommandRefusal } from '../../packages/core-commands/src/commands/refusal.ts';
import { shareRecord } from '../../packages/core-records/src/authority/shares.ts';
import type { TenantQuery } from '../../packages/core-records/src/tenancy/database.ts';

const serverUrl = databaseUrlFromEnvironment();

if (serverUrl === undefined) {
  console.warn('two-shares-at-once: DATABASE_URL is unset, so nothing below ran.');
}

interface World {
  readonly db: FreshDatabase;
  readonly business: string;
  readonly ada: Member;
  readonly ext: Member;
  readonly other: Member;
}

async function open(): Promise<World> {
  const db = await createFreshDatabase({ part: 'twoshares' });
  const business = await insertBusiness(db.app, 'two-shares-at-once');
  await installSpine(db.app, business);
  const ada = await enrol(db.app, business, 'ada');
  const ext = await enrol(db.app, business, 'ext');
  const other = await enrol(db.app, business, 'other');
  await db.app.withBusiness(business, async (tx) => {
    await grantTo(tx, ada, 'write');
    await grantTo(tx, ada, 'share');
  });
  return { db, business, ada, ext, other };
}

async function newTask({ db, business, ada }: World): Promise<string> {
  const command = { command: 'task.create', operationId: randomUUID(), fields: { title: 'one' } };
  const made = await executeCommand(
    db.app,
    business,
    ada.presented,
    'api',
    command as unknown as Parameters<typeof executeCommand>[4],
  );
  if (isCommandRefusal(made)) throw new Error(`create refused ${made.code}`);
  return made.recordId ?? '';
}

async function shareIn(tx: TenantQuery, by: Member, recordId: string, who: Member) {
  const request = { collection: 'task', recordId, personId: who.personId };
  const shared = await shareRecord(tx, by, request);
  if (!shared.ok) throw new Error(`share refused ${shared.refusal.code}`);
  return shared.value;
}

const share = async ({ db, business, ada }: World, recordId: string, who: Member) =>
  await db.app.withBusiness(business, async (tx) => await shareIn(tx, ada, recordId, who));

async function liveGrants({ db, business }: World, recordId: string, who: Member) {
  const rows = await db.admin.execute<{ readonly id: string }>(
    `select id from grants where business_id = $1 and scope_kind = 'record' and scope_id = $2
        and subject_id = $3 and action = 'read' and revoked_at is null`,
    [business, recordId, who.personId],
  );
  return rows.map((row) => row.id);
}

/** One share written and not yet committed; then the same share, asked for beside it. */
async function race(world: World, recordId: string, ending: 'commit' | 'rollback') {
  const { db, business, ada, ext } = world;
  let first = '';
  const write = async (tx: TenantQuery): Promise<void> => {
    first = await shareIn(tx, ada, recordId, ext);
  };
  const held = await hold(db.appUrl, business, write, ending);
  let answered = false;
  const second = share(world, recordId, ext).finally(() => {
    answered = true;
  });
  // With no lock the second answers at once, and the ids tell.
  await revokedOrBehindHolder(db.admin, 'grant', () => answered).finally(held.letGo);
  return { first, second: await second };
}

describe.skipIf(serverUrl === undefined)('two shares of one record at once', () => {
  let world: World;

  beforeAll(async () => {
    world = await open();
  }, 60_000);

  afterAll(async () => {
    await world?.db.drop();
  });

  it('answers both callers with the one share', async () => {
    const task = await newTask(world);
    const { first, second } = await race(world, task, 'commit');
    expect(second).toBe(first);
    expect(await liveGrants(world, task, world.ext)).toStrictEqual([first]);
  });

  it('writes its own when the first is rolled back', async () => {
    const task = await newTask(world);
    const { first, second } = await race(world, task, 'rollback');
    expect(second).not.toBe(first);
    expect(await liveGrants(world, task, world.ext)).toStrictEqual([second]);
  });

  it('keeps nobody waiting for a share with another person', async () => {
    const { db, business, ada, ext } = world;
    const task = await newTask(world);
    const held = await hold(db.appUrl, business, async (tx) => await shareIn(tx, ada, task, ext));
    // Answered while the first share is still uncommitted.
    const theirs = await share(world, task, world.other).finally(held.letGo);
    expect(await liveGrants(world, task, world.other)).toStrictEqual([theirs]);
  });
});
