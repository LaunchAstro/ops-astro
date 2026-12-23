// SPDX-License-Identifier: AGPL-3.0-only
//
// The grant path's own checks (20261223094500_grant_path, #3698). The
// application role inserts no grant and changes nothing of one but its
// revocation, once; `public.issue_grant` writes grants, as its definer, and
// only what the giver may give. `issueGrant` calls it after its own checks; these
// call it straight as the application role, with no code path in front.

/* oxlint-disable no-await-in-loop -- one call after another, in one world */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { asOwner } from '../support/as-owner.ts';
import { hold, waitingOn } from '../support/lock-waits.ts';
import { addClient, agentOwnedBy, enrol, type Member } from '../commands/fixture.ts';
import { insertActor, insertPerson } from '../identity/fixture.ts';
import { createTask, racer, type Schedules } from '../runtime/schedules-harness.ts';
import {
  ARCHIVE,
  NOTHING,
  TRASH,
  DIRECT,
  ISSUE,
  giveAt,
  openGrantWorld,
  parameters,
  type GrantWorld,
} from './grant-path-support.ts';
import { asApp } from './lease-guard-support.ts';
import { pathFacts, pathWrites } from './path-role-support.ts';

const serverUrl = databaseUrlFromEnvironment();
const inHours = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();

// eslint-disable-next-line max-lines-per-function -- one world, its refusals and their controls
describe.skipIf(serverUrl === undefined)('a grant is written only through its path', () => {
  let s: Schedules;
  let other: Schedules;
  let manager: Member;
  let member: Member;
  let clientId: string;
  let taskId: string;
  let holding: GrantWorld['holding'];
  let give: GrantWorld['give'];

  beforeAll(async () => {
    ({ s, other, manager, member, clientId, taskId, holding, give } = await openGrantWorld());
  }, 180_000);

  afterAll(async () => {
    await s?.db.drop();
  });

  it('the application role cannot insert a grant itself, whoever it names', async () => {
    for (const by of [member, manager]) {
      const answer = await asApp(s, s.business, DIRECT, [s.business, member.personId, by.actorId]);
      expect(answer).toMatchObject({
        accepted: false,
        code: '42501',
        message: expect.stringMatching(/permission denied for table grants/u),
      });
    }
  });

  it('the application role changes nothing of a grant but its revocation', async () => {
    const { grant } = await holding('task', 'read');
    for (const change of [
      'expires_at = null',
      "action = 'decide'",
      'can_delegate = true',
      `subject_id = '${member.personId}'`,
      'granted_at = now()',
      'parent_grant_id = null',
    ]) {
      const answer = await asApp(
        s,
        s.business,
        `update public.grants set ${change} where id = $1`,
        [grant],
      );
      expect(answer, change).toMatchObject({ accepted: false, code: '42501' });
    }
    const revoke = 'update public.grants set revoked_at = now() where id = $1 returning id';
    expect(await asApp(s, s.business, revoke, [grant])).toStrictEqual({
      accepted: true,
      rows: [{ id: grant }],
    });
  });

  it('a revocation is written once: never moved, never undone', async () => {
    const { grant } = await holding('task', 'read');
    await s.db.app.withBusiness(s.business, async (tx) => {
      await tx.query('update public.grants set revoked_at = granted_at where id = $1', [grant]);
    });
    for (const again of ['null', "granted_at + interval '1 hour'"]) {
      const text = `update public.grants set revoked_at = ${again} where id = $1`;
      expect(await asApp(s, s.business, text, [grant]), again).toMatchObject({
        accepted: false,
        code: '23514',
        message: expect.stringMatching(/written once/u),
      });
    }
  });

  it('an access manager gives a member a key, over the business or one of its clients', async () => {
    const asked = { holder: member.personId, by: manager.actorId };
    expect(await give(asked)).toBe('given');
    expect(await give({ ...asked, scope: ['party', clientId] })).toBe('given');
    // Not over a client, a record or a business that is not there to give.
    expect(await give({ ...asked, scope: ['party', randomUUID()] })).toBe('refused');
    expect(await give({ ...asked, scope: ['record', taskId] })).toBe('refused');
    expect(await give(asked, other.business)).toMatch(/^23503 /u);
  });

  it('refuses a giver who holds no live key to give, or who is not acting as themselves', async () => {
    const holder = member.personId;
    expect(await give({ holder, by: member.actorId })).toBe('refused');
    // The key itself is not the right to give it, and one client's management is not the business's.
    const near = [
      await holding('task', 'manage'),
      await holding('access', 'share'),
      await holding('access', 'manage', { kind: 'party', id: clientId }),
    ];
    for (const by of near) expect(await give({ holder, by: by.actorId })).toBe('refused');
    const agent = await agentOwnedBy(s.db.app, s.business, manager.personId);
    expect(await give({ holder, by: agent })).toBe('refused');
    for (const ended of ['revoked_at', 'expires_at']) {
      const lapsed = await holding('access', 'manage');
      expect(
        await s.db.admin.execute(
          `update public.grants set ${ended} = clock_timestamp() where id = $1 returning id`,
          [lapsed.grant],
        ),
      ).toHaveLength(1);
      expect(await give({ holder, by: lapsed.actorId }), ended).toBe('refused');
    }
    const dormant = await holding('access', 'manage');
    await s.db.admin.execute(
      'update public.actors set active = false, deactivated_at = now() where id = $1',
      [dormant.actorId],
    );
    expect(await give({ holder, by: dormant.actorId })).toBe('refused');
  });

  it('a grant cannot be the authority it is given under', async () => {
    const own = { holder: member.personId, by: member.actorId } as const;
    expect(await give({ ...own, key: ['access', 'manage'] })).toBe('refused');
  });

  it('gives only a person of this business, a member, and nothing they could pass on', async () => {
    const by = manager.actorId;
    const outside = await s.db.app.withBusiness(s.business, async (tx) => {
      const person = await insertPerson(tx, 'no member');
      return { person, actor: await insertActor(tx, person) };
    });
    expect(await give({ holder: outside.person, by })).toBe('refused');
    expect(await give({ holder: other.decider.personId, by })).toBe('refused');
    expect(await give({ holder: member.actorId, holderKind: 'actor', by })).toBe('refused');
    expect(await give({ holder: member.personId, by, delegable: true })).toBe('refused');
    expect(await give({ holder: member.personId, by, delegable: true, permits: true })).toBe(
      'refused',
    );
  });

  it('a sharer gives the read of that record, to anyone of the business, and no more', async () => {
    const outside = await s.db.app.withBusiness(
      s.business,
      async (tx) => await insertPerson(tx, 'outside'),
    );
    const at = { kind: 'record', id: taskId } as const;
    const asked = { holder: outside, scope: ['record', taskId] } as const;
    for (const by of [
      await holding('task', 'share'),
      await holding('task', 'share', at),
      await holding('access', 'share'),
      await holding('access', 'share', at),
    ]) {
      expect(await give({ ...asked, by: by.actorId })).toBe('given');
      expect(await give({ ...asked, by: by.actorId, key: ['task', 'write'] })).toBe('refused');
      expect(await give({ ...asked, by: by.actorId, key: ['docs', 'read'] })).toBe('refused');
      expect(await give({ holder: outside, by: by.actorId })).toBe('refused');
    }
    const elsewhere = await holding('task', 'share', {
      kind: 'record',
      id: await createTask(s, 'another task'),
    });
    expect(await give({ ...asked, by: elsewhere.actorId })).toBe('refused');
    const trashed = await createTask(s, 'in the trash');
    await s.db.admin.execute(TRASH, [trashed, manager.actorId]);
    const sharer = await holding('task', 'share');
    expect(await give({ holder: outside, by: sharer.actorId, scope: ['record', trashed] })).toBe(
      'refused',
    );
  });

  it("an inviter gives a client's login its two keys at that client, and no more", async () => {
    const holder = await s.db.app.withBusiness(
      s.business,
      async (tx) => await insertPerson(tx, 'client login'),
    );
    const inviter = await holding('access', 'share', { kind: 'party', id: clientId });
    const asked = { holder, by: inviter.actorId, scope: ['party', clientId] } as const;
    expect(await give({ ...asked, key: ['questionnaire', 'read'] })).toBe('given');
    expect(await give({ ...asked, key: ['questionnaire', 'write'] })).toBe('given');
    expect(await give({ ...asked, key: ['questionnaire', 'manage'] })).toBe('refused');
    expect(await give({ ...asked, key: ['task', 'read'] })).toBe('refused');
    const second = randomUUID();
    await addClient(s.db.app, s.business, second, manager);
    const key = ['questionnaire', 'read'] as const;
    expect(await give({ ...asked, key, scope: ['party', second] })).toBe('refused');
    expect(await give({ ...asked, key, scope: ['business', null] })).toBe('refused');
    const wide = await holding('access', 'share');
    expect(await give({ ...asked, by: wide.actorId, key, scope: ['party', second] })).toBe('given');
    await s.db.admin.execute(ARCHIVE, [second, manager.actorId]);
    expect(await give({ ...asked, by: wide.actorId, key, scope: ['party', second] })).toBe(
      'refused',
    );
  });

  it('a grant cut from another stays inside it, and is cut by its holder', async () => {
    const parent = await holding('task', 'read', undefined, true);
    const asked = { holder: member.personId, by: parent.actorId, parent: parent.grant } as const;
    expect(await give(asked)).toBe('given');
    expect(await give({ ...asked, scope: ['record', taskId] })).toBe('given');
    expect(await give({ ...asked, key: ['task', 'write'] })).toBe('refused');
    expect(await give({ ...asked, delegable: true })).toBe('refused');
    expect(await give({ ...asked, delegable: true, permits: true })).toBe('refused');
    expect(await give({ ...asked, by: manager.actorId })).toBe('refused');
    const fixed = await holding('task', 'read');
    expect(await give({ ...asked, by: fixed.actorId, parent: fixed.grant })).toBe('refused');
    // It may not outlive its parent.
    await s.db.admin.execute(
      `update public.grants set expires_at = now() + interval '1 hour' where id = $1`,
      [parent.grant],
    );
    expect(await give(asked)).toBe('refused');
    expect(await give({ ...asked, ends: inHours(2) })).toBe('refused');
    expect(await give({ ...asked, ends: inHours(0.5) })).toBe('given');
  });

  it('runs only at read committed, and only in a business', async () => {
    const nothing = await asApp(s, s.business, ISSUE, NOTHING);
    expect(nothing).toMatchObject({ accepted: true, rows: [{ id: null }] });
    const asked = { holder: member.personId, by: manager.actorId };
    for (const isolation of ['repeatable read', 'serializable'])
      await expect(giveAt(s, isolation, s.business, asked)).rejects.toMatchObject({
        code: '23514',
        message: expect.stringMatching(/read committed/u),
      });
    await expect(giveAt(s, 'read committed', '', asked)).rejects.toMatchObject({ code: '42501' });
  });

  it('refuses a giver whose key was revoked while the write waited, and keeps no row', async () => {
    const giver = await holding('access', 'manage');
    const person = await enrol(s.db.app, s.business, 'given-in-flight');
    // The insert's foreign key locks the giver's actor row, so this parks the write.
    const held = await hold(s.db.appUrl, s.business, async (tx) => {
      await asOwner(tx, 'select id from public.actors where id = $1 for update', [giver.actorId]);
    });
    const database = racer(s);
    try {
      const writing = database.withBusiness(
        s.business,
        async (tx) =>
          await tx.query<{ readonly id: string | null }>(
            ISSUE,
            parameters({ holder: person.personId, by: giver.actorId }),
          ),
      );
      await waitingOn(s.db.admin, 'transactionid', 'issue_grant');
      await s.db.admin.execute('update public.grants set revoked_at = now() where id = $1', [
        giver.grant,
      ]);
      await held.letGo();
      expect((await writing)[0]?.id).toBeNull();
    } finally {
      await held.letGo();
      await database.close();
    }
    expect(
      await s.db.admin.execute('select 1 from public.grants where subject_id = $1', [
        person.personId,
      ]),
    ).toHaveLength(0);
  });

  it('runs as its own role, pinned, under row security, and only the application group calls it', async () => {
    expect(await pathFacts(s.db.admin, 'issue_grant')).toStrictEqual({
      definer: true,
      config: ['search_path=pg_catalog, pg_temp'],
      owner: 'ops_astro_grant_path',
      beyond_its_path: false,
      member: false,
      public: false,
      application: true,
      worker: false,
    });
    expect(await pathWrites(s.db.admin, 'ops_astro_grant_path')).toStrictEqual(['grants INSERT']);
  });
});
