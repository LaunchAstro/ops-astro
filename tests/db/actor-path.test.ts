// SPDX-License-Identifier: AGPL-3.0-only
//
// The identity paths' own checks (20261223103000_actor_path, #3699). The
// application role inserts no actor, deletes none, and changes nothing of one
// but its name and its end, once. A function for each kind writes them, as its
// definer: a person let in by somebody who may, a member's agent, and the
// business's one worker. The commands call them after their own checks, so
// these are the barrier behind them, called straight as the application role
// with no code path in front.

/* oxlint-disable no-await-in-loop -- one call after another, in one world */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { asOwner } from '../support/as-owner.ts';
import { hold, waitingOn } from '../support/lock-waits.ts';
import { addClient, agentOwnedBy, enrol, type Member } from '../commands/fixture.ts';
import { insertPerson } from '../identity/fixture.ts';
import { racer, type Schedules } from '../runtime/schedules-harness.ts';
import { openGrantWorld, type GrantWorld } from './grant-path-support.ts';
import { asApp } from './lease-guard-support.ts';
import { pathFacts, pathWrites } from './path-role-support.ts';

const serverUrl = databaseUrlFromEnvironment();
const PERSON = 'select public.create_person_actor($1, $2, $3, $4) as id';
const AGENT = 'select public.create_agent_actor($1, $2, $3) as id';
const WORKER = 'select public.create_worker_actor($1) as id';
const DENIED = {
  accepted: false,
  code: '42501',
  message: expect.stringMatching(/permission denied for table actors/u) as unknown,
};

// eslint-disable-next-line max-lines-per-function -- one world, its refusals and their controls
describe.skipIf(serverUrl === undefined)('an identity is written only through its path', () => {
  let s: Schedules;
  let other: Schedules;
  let manager: Member;
  let member: Member;
  let clientId: string;
  let holding: GrantWorld['holding'];

  beforeAll(async () => {
    ({ s, other, manager, member, clientId, holding } = await openGrantWorld());
  }, 180_000);

  afterAll(async () => {
    await s?.db.drop();
  });

  const newcomer = async (): Promise<string> =>
    await s.db.app.withBusiness(s.business, async (tx) => await insertPerson(tx, 'newcomer'));

  /** One call as the application role, rolled back: `made`, `refused` or the database's code. */
  const call = async (
    text: string,
    values: readonly unknown[],
    business: string = s.business,
  ): Promise<string> => {
    const id = randomUUID();
    const answer = await asApp(s, business, text, [id, ...values]);
    if (!answer.accepted) return `${answer.code} ${answer.message}`;
    const made = answer.rows[0]?.['id'];
    return made === null ? 'refused' : made === id ? 'made' : 'another';
  };
  const letIn = async (person: string, by: string, client: string | null = null) =>
    await call(PERSON, [person, by, client]);

  it('the application role inserts no identity of any kind, and deletes none', async () => {
    const person = await newcomer();
    for (const [kind, of] of [
      ['person', person],
      ['agent', null],
      ['worker', null],
    ]) {
      const text = `insert into public.actors (business_id, id, kind, person_id)
        values ($1, gen_random_uuid(), $2, $3)`;
      expect(await asApp(s, s.business, text, [s.business, kind, of]), String(kind)).toMatchObject(
        DENIED,
      );
    }
    const agent = await agentOwnedBy(s.db.app, s.business, member.personId);
    expect(
      await asApp(s, s.business, 'delete from public.actors where id = $1', [agent]),
    ).toMatchObject(DENIED);
  });

  it('the application role changes nothing of an identity but its name and its end', async () => {
    const agent = await agentOwnedBy(s.db.app, s.business, member.personId);
    for (const change of [
      `kind = 'worker'`,
      `kind = 'person', person_id = '${member.personId}'`,
      `owner_person_id = '${manager.personId}'`,
      'created_at = now()',
      'id = gen_random_uuid()',
    ]) {
      const text = `update public.actors set ${change} where id = $1`;
      expect(await asApp(s, s.business, text, [agent]), change).toMatchObject(DENIED);
    }
    for (const change of [`display_name = 'Renamed'`, 'active = false, deactivated_at = now()']) {
      const text = `update public.actors set ${change} where id = $1 returning id`;
      expect(await asApp(s, s.business, text, [agent]), change).toMatchObject({
        accepted: true,
        rows: [{ id: agent }],
      });
    }
  });

  it('an identity that was ended stays ended, and its end does not move', async () => {
    const agent = await agentOwnedBy(s.db.app, s.business, member.personId);
    await s.db.app.withBusiness(s.business, async (tx) => {
      await tx.query(
        'update public.actors set active = false, deactivated_at = now() where id = $1',
        [agent],
      );
    });
    for (const again of [
      'active = true, deactivated_at = null',
      `deactivated_at = deactivated_at + interval '1 hour'`,
    ]) {
      const text = `update public.actors set ${again} where id = $1`;
      expect(await asApp(s, s.business, text, [agent]), again).toMatchObject({
        accepted: false,
        code: '23514',
        message: expect.stringMatching(/stays ended/u),
      });
    }
    // The owner's restore (scripts/ops/agent-login-phases.ts) still switches one back on.
    const restored = await s.db.admin.execute(
      'update public.actors set active = true, deactivated_at = null where id = $1 returning id',
      [agent],
    );
    expect(restored).toHaveLength(1);
  });

  it('a person is let in by somebody who may, over the business or at their client', async () => {
    const person = await newcomer();
    expect(await letIn(person, manager.actorId)).toBe('made');
    expect(await letIn(person, (await holding('access', 'share')).actorId)).toBe('made');
    const atClient = await holding('access', 'share', { kind: 'party', id: clientId });
    expect(await letIn(person, atClient.actorId, clientId)).toBe('made');
    // Not over the business, nor at another client.
    const second = randomUUID();
    await addClient(s.db.app, s.business, second, manager);
    expect(await letIn(person, atClient.actorId)).toBe('refused');
    expect(await letIn(person, atClient.actorId, second)).toBe('refused');
  });

  it('refuses a person let in by nobody who may, or by themselves', async () => {
    const person = await newcomer();
    expect(await letIn(person, member.actorId)).toBe('refused');
    expect(await letIn(person, (await holding('task', 'share')).actorId)).toBe('refused');
    const agent = await agentOwnedBy(s.db.app, s.business, manager.personId);
    expect(await letIn(person, agent)).toBe('refused');
    expect(await letIn(person, randomUUID())).toBe('refused');
    for (const ended of ['revoked_at', 'expires_at']) {
      const lapsed = await holding('access', 'manage');
      await s.db.admin.execute(
        `update public.grants set ${ended} = clock_timestamp() where id = $1`,
        [lapsed.grant],
      );
      expect(await letIn(person, lapsed.actorId), ended).toBe('refused');
    }
    // One they already hold, one given to them beside a grant of their own, and another business's.
    expect(await letIn(member.personId, manager.actorId)).toMatch(/^23505 /u);
    const dormant = await holding('access', 'manage');
    await s.db.admin.execute(
      'update public.actors set active = false, deactivated_at = now() where id = $1',
      [dormant.actorId],
    );
    expect(await letIn(dormant.personId, dormant.actorId)).toBe('refused');
    expect(await letIn(dormant.personId, manager.actorId)).toBe('made');
    expect(await letIn(other.decider.personId, manager.actorId)).toMatch(/^23503 /u);
  });

  it('makes an agent for an active member alone, theirs when it is named', async () => {
    expect(await call(AGENT, [member.personId, 'Helper'])).toBe('made');
    expect(await call(AGENT, [member.personId, null])).toBe('made');
    const outside = await newcomer();
    expect(await call(AGENT, [outside, 'Helper'])).toBe('refused');
    expect(await call(AGENT, [outside, null])).toBe('refused');
    const left = await enrol(s.db.app, s.business, 'left');
    await s.db.admin.execute(
      'update public.memberships set active = false, ended_at = now() where person_id = $1',
      [left.personId],
    );
    expect(await call(AGENT, [left.personId, 'Helper'])).toBe('refused');
    const id = randomUUID();
    await s.db.app.withBusiness(s.business, async (tx) => {
      await tx.query(AGENT, [id, member.personId, 'Kept']);
    });
    expect(
      await s.db.admin.execute(
        `select kind, person_id, owner_person_id, display_name, active
           from public.actors where id = $1`,
        [id],
      ),
    ).toMatchObject([
      {
        kind: 'agent',
        person_id: null,
        owner_person_id: member.personId,
        display_name: 'Kept',
        active: true,
      },
    ]);
  });

  it('makes one worker, and answers it when asked again', async () => {
    const first = randomUUID();
    const made = await s.db.app.withBusiness(s.business, async (tx) => [
      ...(await tx.query<{ id: string }>(WORKER, [first])),
      ...(await tx.query<{ id: string }>(WORKER, [randomUUID()])),
    ]);
    expect(made.map((row) => row.id)).toStrictEqual([first, first]);
    expect(await call(WORKER, [])).toBe('another');
    expect(await call(WORKER, [], other.business)).toBe('made');
  });

  it('refuses a person whose inviter lost the key while the insert waited, and keeps no row', async () => {
    const inviter = await holding('access', 'share');
    const person = await newcomer();
    // The insert's foreign key locks the person's row, so this parks the write.
    const held = await hold(s.db.appUrl, s.business, async (tx) => {
      await asOwner(tx, 'select id from public.people where id = $1 for update', [person]);
    });
    const database = racer(s);
    try {
      const making = database.withBusiness(
        s.business,
        async (tx) =>
          await tx.query<{ readonly id: string | null }>(PERSON, [
            randomUUID(),
            person,
            inviter.actorId,
            null,
          ]),
      );
      await waitingOn(s.db.admin, 'transactionid', 'create_person_actor');
      await s.db.admin.execute('update public.grants set revoked_at = now() where id = $1', [
        inviter.grant,
      ]);
      await held.letGo();
      expect((await making)[0]?.id).toBeNull();
    } finally {
      await held.letGo();
      await database.close();
    }
    expect(
      await s.db.admin.execute('select 1 from public.actors where person_id = $1', [person]),
    ).toHaveLength(0);
  });

  it('all run as their own role, pinned, under row security, for the application group alone', async () => {
    for (const name of ['create_person_actor', 'create_agent_actor', 'create_worker_actor'])
      expect(await pathFacts(s.db.admin, name), name).toStrictEqual({
        definer: true,
        config: ['search_path=pg_catalog, pg_temp'],
        owner: 'ops_astro_actor_path',
        beyond_its_path: false,
        member: false,
        public: false,
        application: true,
        worker: false,
      });
    expect(await pathWrites(s.db.admin, 'ops_astro_actor_path')).toStrictEqual(['actors INSERT']);
  });
});
