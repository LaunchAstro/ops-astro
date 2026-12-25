// SPDX-License-Identifier: AGPL-3.0-only
//
// The decision path's own checks (20261223062700_gate_decision_path, #681). The
// application role inserts no gate decision; `public.record_gate_decision` does,
// as its definer, and only for an open gate of the caller's own business, a
// person who may decide it as themselves, and the next place in the chain.
// `decide` calls it after its own checks under the locks, so these are the
// barrier behind them, called straight as the application role with no code
// path in front.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { TenantQuery } from '../../packages/core-records/src/tenancy/database.ts';
import { CHAIN_GENESIS } from '../../packages/core-runtime/src/signing.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { hold, waitingOn } from '../support/lock-waits.ts';
import { agentOwnedBy, enrol, grantTo, type Member } from '../commands/fixture.ts';
import {
  approve,
  createTask,
  freshPurpose,
  openSchedules,
  propose,
  racer,
  reasonOf,
  seedSchedules,
  settle,
  type Schedules,
} from '../runtime/schedules-harness.ts';
import {
  DIRECT,
  RECORD,
  pendingGate,
  recordOnce,
  signed,
  type Change,
  type Decider,
  type Execute,
  type Gate,
} from './gate-decision-support.ts';
import { asApp } from './lease-guard-support.ts';

const serverUrl = databaseUrlFromEnvironment();
const NOT_OPEN = /^23514 .*gate is not open/u;
const NOT_NEXT = /^23514 .*does not follow the chain/u;
const NOT_COVERED = /^42501 .*authority does not cover/u;
const NOT_ITS_ROW = /^23514 .*payload does not say what the row says/u;

// eslint-disable-next-line max-lines-per-function -- one world, its refusals and their controls
describe.skipIf(serverUrl === undefined)('a gate decision is written only through its path', () => {
  let s: Schedules;
  let other: Schedules;
  let stranger: Member;

  beforeAll(async () => {
    s = await openSchedules('decision_path', 1_000_000);
    other = await seedSchedules(s.db, 'decision_path_other', 1_000_000);
    stranger = await enrol(s.db.app, s.business, 'stranger');
  }, 180_000);

  afterAll(async () => {
    await s?.db.drop();
  });

  const pending = async (): Promise<Gate> => await pendingGate(s);
  const record = async (
    gate: Gate,
    by: Decider = s.decider,
    how: Parameters<typeof recordOnce>[3] = {},
  ): Promise<string> => await recordOnce(s, gate, by, how);

  it('the application role cannot insert a decision itself, whoever it names', async () => {
    const { gateId } = await pending();
    for (const by of [stranger, s.decider]) {
      // oxlint-disable-next-line no-await-in-loop
      const parameters = await signed(s.db.admin.execute as Execute, s.business, gateId, by);
      // oxlint-disable-next-line no-await-in-loop
      const answer = await asApp(s, s.business, DIRECT, [s.business, ...parameters]);
      expect(answer).toMatchObject({
        accepted: false,
        code: '42501',
        message: expect.stringMatching(/permission denied for table gate_decisions/u),
      });
    }
  });

  it('takes the decision of a person who may decide the task, at either scope', async () => {
    const gate = await pending();
    expect(await record(gate)).toBe('accepted');
    const onTask = await enrol(s.db.app, s.business, 'on-the-task');
    await s.db.app.withBusiness(s.business, async (tx) => {
      await grantTo(tx, onTask, 'decide', { kind: 'record', id: gate.taskId });
    });
    expect(await record(gate, onTask)).toBe('accepted');
    // Their grant is on that task alone, and an escalated gate needs the whole business.
    expect(await record(await pending(), onTask)).toMatch(NOT_COVERED);
    const escalate = `update public.gates g
        set escalated_at = now(), escalated_to_person_id = a.person_id,
            escalated_by_person_id = a.person_id, escalated_by_actor_id = a.id
       from public.actors a where g.id = $1 and a.id = '${s.decider.actorId}'`;
    expect(await record(gate, onTask, { before: escalate })).toMatch(NOT_COVERED);
    expect(await record(gate, s.decider, { before: escalate })).toBe('accepted');
  });

  it('refuses a decider without live decide, or not acting as themselves', async () => {
    const gate = await pending();
    expect(await record(gate, stranger)).toMatch(NOT_COVERED);
    // Write on the task, and decide on another collection, are not decide on the task.
    const near = await enrol(s.db.app, s.business, 'near');
    await s.db.app.withBusiness(s.business, async (tx) => {
      await grantTo(tx, near, 'write');
      await grantTo(tx, near, 'decide', undefined, false, 'proposal');
    });
    expect(await record(gate, near)).toMatch(NOT_COVERED);
    const agent = await agentOwnedBy(s.db.app, s.business, s.decider.personId);
    const { personId } = s.decider;
    expect(await record(gate, { personId, actorId: agent })).toMatch(NOT_COVERED);
    expect(await record(gate, { personId, actorId: stranger.actorId })).toMatch(NOT_COVERED);
    const deactivate = `update public.actors set active = false, deactivated_at = now()
      where id = '${s.decider.actorId}' and $1::uuid is not null`;
    expect(await record(gate, s.decider, { before: deactivate })).toMatch(NOT_COVERED);
    const ended = (column: string): string => `update public.grants set ${column} = now()
      where action = 'decide' and subject_id = '${personId}' and $1::uuid is not null`;
    expect(await record(gate, s.decider, { before: ended('revoked_at') })).toMatch(NOT_COVERED);
    expect(await record(gate, s.decider, { before: ended('expires_at') })).toMatch(NOT_COVERED);
  });

  it.each([
    ['expired', `update public.gates set expires_at = now() where id = $1`],
    ['decided', `update public.gates set state = 'rejected', decided_at = now() where id = $1`],
    [
      'on a superseded version',
      `update public.proposal_versions v set superseded_at = now() from public.gates g
        where g.id = $1 and v.id = g.version_id`,
    ],
    [
      'on an ended lineage',
      `update public.proposal_lineages l
          set state = 'cancelled', terminal_reason = 'synthetic', terminal_at = now()
         from public.gates g where g.id = $1 and l.id = g.lineage_id`,
    ],
    [
      'on a task in the trash',
      `update public.records t
          set deleted_at = now(), trash_batch_id = gen_random_uuid(),
              deleted_by_actor_id = (select id from public.actors
                                      where business_id = t.business_id and kind = 'person' limit 1)
         from public.gates g join public.planned_runs r on r.id = g.run_id
        where g.id = $1 and t.id = r.task_id`,
    ],
  ])('refuses a gate that is %s', async (_, before) => {
    expect(await record(await pending(), s.decider, { before })).toMatch(NOT_OPEN);
  });

  it("refuses another gate's version, lineage or round, and another business's gate", async () => {
    const gate = await pending();
    const elsewhere = await pending();
    const [theirs] = await s.db.admin.execute<{ version: string; lineage: string }>(
      'select version_id as version, lineage_id as lineage from public.gates where id = $1',
      [elsewhere.gateId],
    );
    for (const change of [{ version: theirs?.version }, { lineage: theirs?.lineage }, { round: 2 }])
      // oxlint-disable-next-line no-await-in-loop
      expect(await record(gate, s.decider, { change })).toMatch(NOT_OPEN);
    // A key names it in this business, so the foreign key refuses it first.
    const foreign = await record(await pendingGate(other));
    expect(foreign).toMatch(/^23503 /u);
    expect(await record(gate, s.decider, { business: other.business })).toMatch(/^23503 /u);
  });

  it('refuses a decision that does not follow the chain head', async () => {
    const decided = await propose(s, await createTask(s, 'the head'), { purpose: freshPurpose() });
    await approve(s, decided);
    const gate = await pending();
    const [head] = await s.db.admin.execute<{ seq: number }>(
      'select max(seq)::int as seq from public.gate_decisions where business_id = $1',
      [s.business],
    );
    const next = Number(head?.seq) + 1;
    expect(await record(gate, s.decider, { change: { prev: 'a'.repeat(64) } })).toMatch(NOT_NEXT);
    expect(await record(gate, s.decider, { change: { prev: CHAIN_GENESIS } })).toMatch(NOT_NEXT);
    expect(await record(gate, s.decider, { change: { seq: next + 1 } })).toMatch(NOT_NEXT);
    expect(await record(gate, s.decider, { change: { seq: next } })).toBe('accepted');
  });

  it('refuses a payload that is not the v3 one, or not made in this transaction', async () => {
    const gate = await pending();
    const changes: readonly Change[] = [
      { link: 2 },
      { link: undefined },
      { note: undefined },
      { note: 7 },
      { decidedAt: '2026-01-01T00:00:00.000000Z' },
      { gate: gate.gateId.toUpperCase() },
      { extra: true } as Change,
    ];
    for (const change of changes)
      // oxlint-disable-next-line no-await-in-loop
      expect(await record(gate, s.decider, { change })).toMatch(NOT_ITS_ROW);
  });

  it('runs only at read committed, where it can judge after its waits', async () => {
    const gate = await pending();
    for (const isolation of ['repeatable read', 'serializable'])
      // oxlint-disable-next-line no-await-in-loop
      expect(await record(gate, s.decider, { isolation })).toMatch(/^23514 .*read committed/u);
  });

  it('refuses a decide grant revoked while the write waited', async () => {
    const { gateId } = await pending();
    const member = await enrol(s.db.app, s.business, 'revoked-in-flight');
    const grant = await s.db.app.withBusiness(
      s.business,
      async (tx) => await grantTo(tx, member, 'decide'),
    );
    await s.db.admin.execute(
      `update public.memberships set role_key = 'owner' where person_id = $1`,
      [member.personId],
    );
    // The owner stamp reads the decider's membership for share, so this parks the write.
    const held = await hold(s.db.appUrl, s.business, async (tx) => {
      await tx.query('select 1 from public.memberships where person_id = $1 for update', [
        member.personId,
      ]);
    });
    const database = racer(s);
    try {
      const writing = settle([
        database.withBusiness(s.business, async (tx: TenantQuery) => {
          const run: Execute = async (text, parameters = []) => await tx.query(text, parameters);
          await tx.query(RECORD, await signed(run, s.business, gateId, member));
        }),
      ]);
      await waitingOn(s.db.admin, 'transactionid', 'record_gate_decision');
      await s.db.admin.execute('update public.grants set revoked_at = now() where id = $1', [
        grant,
      ]);
      await held.letGo();
      const [outcome] = await writing;
      expect(reasonOf(outcome as PromiseSettledResult<unknown>)).toMatch(NOT_COVERED);
    } finally {
      await held.letGo();
      await database.close();
    }
    const rows = await s.db.admin.execute(
      'select 1 from public.gate_decisions where gate_id = $1',
      [gateId],
    );
    expect(rows).toHaveLength(0);
  });

  it('runs as its own role, pinned, under row security, and only the application group calls it', async () => {
    const [fn] = await s.db.admin.execute<Record<string, unknown>>(
      `select p.prosecdef as definer, p.proconfig as config, r.rolname as owner,
              r.rolsuper or r.rolbypassrls or r.rolcanlogin as beyond_its_path,
              exists (select 1 from pg_auth_members m
                       where m.member = r.oid
                          or (m.roleid = r.oid and (m.inherit_option or m.set_option))) as member,
              has_function_privilege('public', p.oid, 'EXECUTE') as public,
              has_function_privilege('ops_astro_app', p.oid, 'EXECUTE') as application,
              has_function_privilege('ops_astro_worker', p.oid, 'EXECUTE') as worker
         from pg_proc p join pg_roles r on r.oid = p.proowner
        where p.oid = 'public.record_gate_decision'::regproc`,
    );
    expect({ ...fn }).toStrictEqual({
      definer: true,
      config: ['search_path=pg_catalog, pg_temp'],
      owner: 'ops_astro_decision_path',
      beyond_its_path: false,
      member: false,
      public: false,
      application: true,
      worker: false,
    });
    // It writes decisions and nothing else; `joined_at` is what `for share` asks of it.
    const writes = await s.db.admin.execute<{ line: string }>(
      `select c.relname || ' ' || acl.privilege_type as line
         from pg_class c, lateral aclexplode(c.relacl) acl
        where acl.grantee = 'ops_astro_decision_path'::regrole and acl.privilege_type <> 'SELECT'
       union all
       select a.attrelid::regclass || '.' || a.attname || ' ' || acl.privilege_type
         from pg_attribute a, lateral aclexplode(a.attacl) acl
        where acl.grantee = 'ops_astro_decision_path'::regrole
        order by 1`,
    );
    expect(writes.map((row) => row.line)).toStrictEqual([
      'gate_decisions INSERT',
      'memberships.joined_at UPDATE',
    ]);
    // A call naming nothing records nothing.
    const none = await asApp(s, s.business, RECORD, [null, null, null, null]);
    expect(none).toStrictEqual({ accepted: true, rows: [{ id: null }] });
  });
});
