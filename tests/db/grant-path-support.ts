// SPDX-License-Identifier: AGPL-3.0-only
//
// What the grant path's suite calls it with (20261223094500_grant_path, #3698), and the
// insert the application role may no longer make. Not a suite.

import { randomUUID } from 'node:crypto';
import { addClient, enrol, grantTo, type Member } from '../commands/fixture.ts';
import {
  createTask,
  openSchedules,
  seedSchedules,
  type Schedules,
} from '../runtime/schedules-harness.ts';
import { asApp } from './lease-guard-support.ts';

export const ISSUE = `select public.issue_grant($1, $2::uuid, $3, $4::uuid, $5, $6, $7, $8, $9::uuid,
                                         $10::uuid, $11::timestamptz) as id`;
export const DIRECT = `insert into public.grants
  (business_id, id, subject_kind, subject_id, scope_kind, scope_id, collection, action,
   granted_by_actor_id)
  values ($1, gen_random_uuid(), 'person', $2, 'business', null, 'task', 'decide', $3)`;

/** A call naming nothing. */
export const NOTHING: readonly null[] = Array.from({ length: 11 }, () => null);
/** A record put in the trash, and a client archived, by an actor. */
export const TRASH = `update public.records
    set deleted_at = now(), deleted_by_actor_id = $2, trash_batch_id = gen_random_uuid()
  where id = $1`;
export const ARCHIVE =
  'update public.clients set archived_at = now(), archived_by_actor_id = $2 where id = $1';

export interface Asked {
  readonly holder: string;
  readonly by: string;
  readonly holderKind?: string;
  readonly scope?: readonly [string, string | null];
  readonly key?: readonly [string, string];
  readonly delegable?: boolean;
  readonly permits?: boolean;
  readonly parent?: string;
  readonly ends?: string;
}

export const parameters = (asked: Asked): readonly unknown[] => [
  asked.holderKind ?? 'person',
  asked.holder,
  ...(asked.scope ?? ['business', null]),
  ...(asked.key ?? ['task', 'read']),
  asked.delegable ?? false,
  asked.permits ?? false,
  asked.parent ?? null,
  asked.by,
  asked.ends ?? null,
];

/** A business with an access manager, a member, a client and a task, and a second business. */
export interface GrantWorld {
  readonly s: Schedules;
  readonly other: Schedules;
  readonly manager: Member;
  readonly member: Member;
  readonly clientId: string;
  readonly taskId: string;
  /** Someone new who holds this one key, live. */
  readonly holding: (
    collection: string,
    action: 'read' | 'write' | 'share' | 'manage',
    scope?: { readonly kind: 'party' | 'record'; readonly id: string },
    delegable?: boolean,
  ) => Promise<Member & { readonly grant: string }>;
  /** One call as the application role, rolled back: `given`, `refused` or the database's code. */
  readonly give: (asked: Asked, business?: string) => Promise<string>;
}

export async function openGrantWorld(): Promise<GrantWorld> {
  const s = await openSchedules('grant_path', 1_000_000);
  const holding: GrantWorld['holding'] = async (collection, action, scope, delegable = false) => {
    const made = await enrol(s.db.app, s.business, `${collection}-${action}`);
    const grant = await s.db.app.withBusiness(
      s.business,
      async (tx) => await grantTo(tx, made, action, scope, delegable, collection),
    );
    return { ...made, grant };
  };
  const give: GrantWorld['give'] = async (asked, business = s.business) => {
    const answer = await asApp(s, business, ISSUE, parameters(asked));
    if (!answer.accepted) return `${answer.code} ${answer.message}`;
    return answer.rows[0]?.['id'] === null ? 'refused' : 'given';
  };
  const other = await seedSchedules(s.db, 'grant_path_other', 1_000_000);
  const manager = await holding('access', 'manage');
  const member = await enrol(s.db.app, s.business, 'member');
  const clientId = randomUUID();
  await addClient(s.db.app, s.business, clientId, manager);
  const taskId = await createTask(s, 'grant path');
  return { s, other, manager, member, clientId, taskId, holding, give };
}

/** One call as the application role at an isolation level, kept if the database takes it. */
export async function giveAt(
  s: Schedules,
  isolation: string,
  business: string,
  asked: Asked,
): Promise<unknown> {
  return await s.db.admin.transaction(async (execute) => {
    await execute(`set transaction isolation level ${isolation}`);
    await execute('set local role ops_astro_app');
    await execute(`select set_config('app.business_id', $1, true)`, [business]);
    return await execute(ISSUE, parameters(asked));
  });
}
