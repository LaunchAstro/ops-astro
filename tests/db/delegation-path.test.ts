// SPDX-License-Identifier: AGPL-3.0-only
//
// The delegation path's own checks (20261223100500_delegation_path, #3697). The
// application role inserts no delegation and changes nothing of one but its
// end, once; `public.mint_delegation` writes them, as its definer, and only
// what the person holds, and `public.renew_delegation` moves an expiry only
// with the delegation's own live lease. The mint and the heartbeat call them
// after their own checks, so these are the barrier behind them, called
// straight as the application role with no code path in front.

/* oxlint-disable no-await-in-loop -- one call after another, in one world */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { asOwner } from '../support/as-owner.ts';
import { hold, waitingOn } from '../support/lock-waits.ts';
import { addClient, agentOwnedBy, enrol, grantTo, type Member } from '../commands/fixture.ts';
import {
  createTask,
  openSchedules,
  racer,
  seedSchedules,
  type Schedules,
} from '../runtime/schedules-harness.ts';
import {
  DIRECT,
  MINT,
  RENEW,
  expiryOf,
  launchOf,
  mint,
  mintKept,
  parameters,
  soon,
  type Asked,
} from './delegation-path-support.ts';
import { asApp } from './lease-guard-support.ts';
import { pathFacts, pathWrites } from './path-role-support.ts';

const serverUrl = databaseUrlFromEnvironment();
const DENIED = {
  accepted: false,
  code: '42501',
  message: expect.stringMatching(/permission denied for table delegations/u) as unknown,
};

// eslint-disable-next-line max-lines-per-function -- one world, its refusals and their controls
describe.skipIf(serverUrl === undefined)('a delegation is written only through its path', () => {
  let s: Schedules;
  let other: Schedules;
  let task: string;
  let agent: string;

  beforeAll(async () => {
    s = await openSchedules('delegation_path', 1_000_000);
    other = await seedSchedules(s.db, 'delegation_path_other', 1_000_000);
    task = await createTask(s, 'delegation path');
    agent = await agentOwnedBy(s.db.app, s.business, s.decider.personId);
  }, 180_000);

  afterAll(async () => {
    await s?.db.drop();
  });

  const by = (member: Member, more: Partial<Asked> = {}): Asked => ({
    agent,
    person: member.personId,
    minter: member.actorId,
    task,
    ...more,
  });

  it('the application role cannot insert a delegation itself', async () => {
    expect(await asApp(s, s.business, DIRECT, parameters(by(s.decider)))).toMatchObject(DENIED);
  });

  it('the application role changes nothing of a delegation but its end, and writes that once', async () => {
    const id = await mintKept(s, by(s.decider));
    for (const change of [
      `expires_at = expires_at + interval '1 day'`,
      `actions = array['read']`,
      `collections = array['task', 'run']`,
      'granted_at = now()',
      `purpose = 'another'`,
      `purpose_scope_id = gen_random_uuid()`,
      `credential_hash = repeat('0', 64)`,
      'parent_delegation_id = null',
    ]) {
      const text = `update public.delegations set ${change} where id = $1`;
      expect(await asApp(s, s.business, text, [id]), change).toMatchObject(DENIED);
    }
    for (const end of ['revoked_at', 'settled_at']) {
      const ended = await mintKept(s, by(s.decider));
      await s.db.app.withBusiness(s.business, async (tx) => {
        await tx.query(`update public.delegations set ${end} = granted_at where id = $1`, [ended]);
      });
      for (const again of ['null', `granted_at + interval '1 hour'`]) {
        const text = `update public.delegations set ${end} = ${again} where id = $1`;
        expect(await asApp(s, s.business, text, [ended]), `${end} ${again}`).toMatchObject({
          accepted: false,
          code: '23514',
          message: expect.stringMatching(/end is written once/u),
        });
      }
    }
  });

  it('mints what the person holds over the business, and no pair they do not', async () => {
    expect(await mint(s, by(s.decider, { actions: ['read', 'comment', 'write'] }))).toBe('minted');
    expect(await mint(s, by(s.decider, { collections: ['task', 'run'] }))).toBe('not_covered');
    const runner = await enrol(s.db.app, s.business, 'runner');
    await s.db.app.withBusiness(s.business, async (tx) => {
      await grantTo(tx, runner, 'read');
      await grantTo(tx, runner, 'write', undefined, false, 'run');
    });
    // `run` carries write alone, so its read is no pair of the purpose; the task's write is.
    const asked = { collections: ['task', 'run'], actions: ['read'] } as const;
    expect(await mint(s, by(runner, { collections: ['task'], actions: ['read'] }))).toBe('minted');
    expect(await mint(s, by(runner, asked))).toBe('minted');
    expect(await mint(s, by(runner, { ...asked, actions: ['read', 'write'] }))).toBe('not_covered');
    // A purpose left with no pair at all is no purpose.
    expect(await mint(s, by(runner, { collections: ['run'], actions: ['read'] }))).toBe(
      'not_covered',
    );
  });

  it('refuses an action no agent holds, whoever delegates it', async () => {
    const wide = await enrol(s.db.app, s.business, 'wide');
    await s.db.app.withBusiness(s.business, async (tx) => {
      for (const action of ['share', 'manage', 'read'] as const) await grantTo(tx, wide, action);
    });
    expect(await mint(s, by(wide, { actions: ['read'] }))).toBe('minted');
    for (const action of ['share', 'manage'])
      expect(await mint(s, by(wide, { actions: ['read', action] })), action).toBe('not_covered');
    expect(await mint(s, by(s.decider, { actions: ['read', 'decide'] }))).toMatch(/^23514 /u);
  });

  it("a pickup needs the whole business, and a launch may rest on its own task's grant", async () => {
    const onTask = await enrol(s.db.app, s.business, 'on-the-task');
    await s.db.app.withBusiness(s.business, async (tx) => {
      for (const action of ['read', 'write'] as const)
        await grantTo(tx, onTask, action, { kind: 'record', id: task });
    });
    expect(await mint(s, by(onTask))).toBe('not_covered');
    expect(await mint(s, by(onTask, { purpose: launchOf(task) }))).toBe('minted');
    // Another task's launch is not this grant's, and neither is a launch's name on another task.
    const elsewhere = await createTask(s, 'another task');
    expect(await mint(s, by(onTask, { task: elsewhere, purpose: launchOf(elsewhere) }))).toBe(
      'not_covered',
    );
    expect(await mint(s, by(onTask, { task: elsewhere, purpose: launchOf(task) }))).toBe(
      'not_covered',
    );
  });

  it("a launch by staff reaches a client's task by their grant on that client", async () => {
    const clientId = randomUUID();
    await addClient(s.db.app, s.business, clientId, s.decider);
    const forClient = await createTask(s, 'for the client');
    await s.db.admin.execute(
      `update public.records set data = data || jsonb_build_object('client', $2::text)
        where id = $1`,
      [forClient, clientId],
    );
    const staff = await enrol(s.db.app, s.business, 'staff');
    await s.db.app.withBusiness(s.business, async (tx) => {
      await grantTo(tx, staff, 'read', { kind: 'party', id: clientId });
    });
    const reading = { actions: ['read'] } as const;
    const launch = { ...reading, task: forClient, purpose: launchOf(forClient) };
    expect(await mint(s, by(staff, launch))).toBe('minted');
    expect(await mint(s, by(staff, { ...reading, task: forClient }))).toBe('not_covered');
    expect(await mint(s, by(staff, { ...reading, purpose: launchOf(task) }))).toBe('not_covered');
    await s.db.admin.execute(
      'update public.memberships set active = false, ended_at = now() where person_id = $1',
      [staff.personId],
    );
    expect(await mint(s, by(staff, launch))).toBe('not_covered');
  });

  it("refuses a minter who is not that person's own acting identity", async () => {
    const stranger = await enrol(s.db.app, s.business, 'stranger');
    expect(await mint(s, by(s.decider, { minter: stranger.actorId }))).toBe('not_covered');
    // An agent mints nothing: the table's own guard (0008) refuses it first.
    expect(await mint(s, by(s.decider, { minter: agent }))).toMatch(/^23514 .*not a person actor/u);
    expect(await mint(s, by(stranger))).toBe('not_covered');
    // Another business's person is nobody here, to the table's guard (0008) as to its keys.
    expect(await mint(s, by(other.decider))).toMatch(/^23514 .*not a person actor/u);
    expect(await mint(s, by(s.decider), other.business)).toMatch(/^23514 |^23503 /u);
  });

  it('refuses an expiry already past, and a grant that ended', async () => {
    const brief = await enrol(s.db.app, s.business, 'brief');
    const grant = await s.db.app.withBusiness(
      s.business,
      async (tx) => await grantTo(tx, brief, 'read'),
    );
    const reading = by(brief, { actions: ['read'] });
    expect(await mint(s, reading)).toBe('minted');
    expect(await mint(s, { ...reading, ends: soon(-5) })).toMatch(/^23514 |^not_covered$/u);
    await s.db.admin.execute(
      'update public.grants set expires_at = clock_timestamp() where id = $1',
      [grant],
    );
    expect(await mint(s, reading)).toBe('not_covered');
  });

  it('answers a purpose the agent already holds, and leaves that delegation alone', async () => {
    const asked = by(s.decider, { purpose: 'held_already' });
    const id = await mintKept(s, asked);
    const before = await expiryOf(s, id);
    expect(await mint(s, { ...asked, ends: soon(7200) })).toBe('already_live');
    expect(await expiryOf(s, id)).toBe(before);
  });

  it('a child needs its parent live, by the clock', async () => {
    const parent = await mintKept(s, by(s.decider));
    const helper = await agentOwnedBy(s.db.app, s.business, s.decider.personId);
    const child = by(s.decider, { agent: helper, parent, actions: ['read'] });
    expect(await mint(s, child)).toBe('minted');
    expect(await mint(s, { ...child, actions: ['read', 'write'] })).toMatch(
      /^23514 .*strict subset/u,
    );
    await s.db.app.withBusiness(s.business, async (tx) => {
      await tx.query('update public.delegations set settled_at = now() where id = $1', [parent]);
    });
    expect(await mint(s, child)).toMatch(/^23514 .*live parent/u);
  });

  it('refuses a person whose grant was revoked while the mint waited, and keeps no row', async () => {
    const giver = await enrol(s.db.app, s.business, 'revoked-in-flight');
    const grant = await s.db.app.withBusiness(
      s.business,
      async (tx) => await grantTo(tx, giver, 'read'),
    );
    const asked = by(giver, { actions: ['read'], purpose: 'waited' });
    // The insert's foreign key locks the person's row, so this parks the mint.
    const held = await hold(s.db.appUrl, s.business, async (tx) => {
      await asOwner(tx, 'select id from public.people where id = $1 for update', [giver.personId]);
    });
    const database = racer(s);
    try {
      const minting = database.withBusiness(
        s.business,
        async (tx) => await tx.query<{ readonly outcome: string }>(MINT, parameters(asked)),
      );
      await waitingOn(s.db.admin, 'transactionid', 'mint_delegation');
      await s.db.admin.execute('update public.grants set revoked_at = now() where id = $1', [
        grant,
      ]);
      await held.letGo();
      expect((await minting)[0]?.outcome).toBe('not_covered');
    } finally {
      await held.letGo();
      await database.close();
    }
    expect(
      await s.db.admin.execute(`select 1 from public.delegations where purpose = 'waited'`),
    ).toHaveLength(0);
  });

  it('both run as their own role, pinned, under row security, for the application group alone', async () => {
    for (const name of ['mint_delegation', 'renew_delegation'])
      expect(await pathFacts(s.db.admin, name)).toStrictEqual({
        definer: true,
        config: ['search_path=pg_catalog, pg_temp'],
        owner: 'ops_astro_delegation_path',
        beyond_its_path: false,
        member: false,
        public: false,
        application: true,
        worker: false,
      });
    // `released_at` is what `for update` on a lease asks of it.
    expect(await pathWrites(s.db.admin, 'ops_astro_delegation_path')).toStrictEqual([
      'delegations INSERT',
      'delegations.expires_at UPDATE',
      'leases.released_at UPDATE',
    ]);
  });

  it('both run only at read committed', async () => {
    const early = async (text: string, values: readonly unknown[]): Promise<unknown> =>
      await s.db.admin.transaction(async (execute) => {
        await execute('set transaction isolation level repeatable read');
        await execute('set local role ops_astro_app');
        await execute(`select set_config('app.business_id', $1, true)`, [s.business]);
        return await execute(text, values);
      });
    const refused = { code: '23514', message: expect.stringMatching(/read committed/u) as unknown };
    await expect(early(MINT, parameters(by(s.decider)))).rejects.toMatchObject(refused);
    await expect(early(RENEW, [randomUUID(), randomUUID()])).rejects.toMatchObject(refused);
  });
});
