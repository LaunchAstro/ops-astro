// SPDX-License-Identifier: AGPL-3.0-only
//
// #4058: on a business of 5,000 tasks and 50,000 messages, the unread read finds a
// person's own tasks and their messages by index, and scans neither whole. The
// plan is the one Postgres makes with statistics, asked of the statement the read
// sends, and it is printed, so a run's log records it.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readUnreadTasks, type TenantQuery } from '../../packages/core-records/src/index.ts';
import { installTaskSpine } from '../../packages/core-records/src/tasks/install.ts';
import { enrol, grantTo, type Member } from '../commands/fixture.ts';
import { insertActor, insertBusiness, insertPerson } from '../identity/fixture.ts';
import {
  createFreshDatabase,
  databaseUrlFromEnvironment,
  type FreshDatabase,
} from '../support/fresh-database.ts';

interface PlanNode {
  readonly 'Node Type': string;
  readonly 'Relation Name'?: string;
  readonly 'Index Name'?: string;
  readonly 'Actual Rows': number;
  readonly 'Actual Loops': number;
  readonly 'Rows Removed by Filter'?: number;
  readonly Plans?: readonly PlanNode[];
}

const TASKS = 5000;
const MESSAGES = 50_000;

const nodesOf = (plan: PlanNode): readonly PlanNode[] => [
  plan,
  ...(plan.Plans ?? []).flatMap((child) => nodesOf(child)),
];
/** The rows a node read, kept or filtered out, over all its loops. */
const rowsOf = (node: PlanNode): number =>
  (node['Actual Rows'] + (node['Rows Removed by Filter'] ?? 0)) * node['Actual Loops'];

// eslint-disable-next-line max-lines-per-function -- one seeded business, and what is asked of it
describe.skipIf(databaseUrlFromEnvironment() === undefined)('Unread on a big business', () => {
  let db: FreshDatabase;
  let business: Parameters<FreshDatabase['app']['withBusiness']>[0];
  let hana: Member;

  beforeAll(async () => {
    db = await createFreshDatabase({ part: 'unreadcost' });
    business = await insertBusiness(db.app, 'alpha');
    hana = await enrol(db.app, business, 'Hana');
    const { spine, authors } = await db.app.withBusiness(business, async (tx) => {
      const installed = await installTaskSpine(tx);
      await grantTo(tx, hana, 'read');
      const actors: string[] = [];
      for (let i = 0; i < 20; i += 1) {
        // oxlint-disable-next-line no-await-in-loop -- one transaction
        actors.push(await insertActor(tx, await insertPerson(tx, `Writer ${String(i)}`)));
      }
      return { spine: installed, authors: actors };
    });
    await db.admin.execute(
      `update public.businesses set task_unread_since = now() - interval '1 year' where id = $1`,
      [business],
    );
    // Hana is given one task in a hundred; the messages go round the tasks and their writers.
    await db.admin.execute(
      `insert into public.records (business_id, id, record_type_id, data)
       select $1, gen_random_uuid(), $2, jsonb_strip_nulls(jsonb_build_object(
                'title', 'Task ' || g, 'key', 'BIG-' || g, 'source', 'person', 'board_rank', g,
                'assignee', case when g % 100 = 0 then $3::text end))
         from generate_series(1, ${String(TASKS)}) as g`,
      [business, spine.taskTypeId, hana.personId],
    );
    await db.admin.execute(
      `insert into public.records (business_id, id, record_type_id, data)
       select $1, gen_random_uuid(), $2, jsonb_build_object(
                'task', t.id, 'author', ($4::text[])[1 + g % 20], 'comment_type', 'note',
                'audience', 'internal', 'body', 'message ' || g, 'source', 'person',
                'posted_at', to_char((now() - make_interval(secs => g)) at time zone 'utc',
                                     'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
         from generate_series(1, ${String(MESSAGES)}) as g
         join (select id, row_number() over (order by txt_1) as n from public.records
                where business_id = $1 and record_type_id = $3) t on t.n = 1 + g % ${String(TASKS)}`,
      [business, spine.taskCommentTypeId, spine.taskTypeId, authors],
    );
    await db.admin.execute('analyze');
  }, 300_000);
  afterAll(async () => {
    await db?.drop();
  });

  it('lists her own fifty and scans neither the tasks nor the messages whole', async () => {
    const { listed, plan } = await db.app.withBusiness(business, async (tx) => {
      const sent: { sql: string; parameters: readonly unknown[] | undefined }[] = [];
      const kept: TenantQuery = {
        businessId: tx.businessId,
        query: async (sql, parameters) => {
          sent.push({ sql, parameters });
          return await tx.query(sql, parameters);
        },
      };
      const tasks = await readUnreadTasks(kept, hana.personId);
      expect(sent).toHaveLength(1);
      const [explained] = await tx.query<{ 'QUERY PLAN': readonly [{ Plan: PlanNode }] }>(
        `explain (analyze, format json) ${sent[0]!.sql}`,
        sent[0]!.parameters as unknown[],
      );
      return { listed: tasks, plan: explained!['QUERY PLAN'][0].Plan };
    });
    expect(listed).toHaveLength(TASKS / 100);
    expect(new Set(listed.map((task) => task.unread))).toEqual(new Set([MESSAGES / TASKS]));
    const records = nodesOf(plan).filter((node) => node['Relation Name'] === 'records');
    const line = (node: PlanNode): string =>
      `${node['Node Type']} on records${node['Index Name'] === undefined ? '' : ` by ${node['Index Name']}`}: ${String(rowsOf(node))} rows`;
    console.info(`task.unread plan\n${records.map((node) => line(node)).join('\n')}`);
    expect(records.length).toBeGreaterThan(0);
    expect(records.filter((node) => node['Node Type'] === 'Seq Scan')).toEqual([]);
    // Her tasks, each looked up again by its id, and their messages: never the business's.
    const read = records.reduce((sum, node) => sum + rowsOf(node), 0);
    expect(read).toBeLessThan((TASKS + MESSAGES) / 20);
  }, 120_000);

  it('a person with no part in any task reads none of them', async () => {
    const other = await enrol(db.app, business, `Olga ${randomUUID().slice(0, 4)}`);
    await db.app.withBusiness(business, async (tx) => await grantTo(tx, other, 'read'));
    expect(
      await db.app.withBusiness(business, async (tx) => await readUnreadTasks(tx, other.personId)),
    ).toEqual([]);
  });
});
