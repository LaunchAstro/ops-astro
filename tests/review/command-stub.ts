// SPDX-License-Identifier: AGPL-3.0-only
//
// A review or reference command without a database: every statement answers with one row that
// serves them all, and the two last authority reads answer as the case says. It proves what a
// command answers and asks, never what a statement matches.

import type { CommandContext } from '../../packages/core-commands/src/commands/context.ts';
import type { Delegation, TenantQuery } from '../../packages/core-records/src/index.ts';

export const ID: string = '0195f3a0-0000-7000-8000-000000000001';
const OTHER = '0195f3a0-0000-7000-8000-000000000002';

/** One row that answers every statement these writes make, whatever they select. */
export const ROW: Readonly<Record<string, unknown>> = {
  id: ID,
  review_id: ID,
  task_id: ID,
  party_id: ID,
  client_id: ID,
  kind: 'page',
  page_url: 'https://agency.example/about',
  path: 'about.html',
  revision_count: 1,
  bound: true,
  width: 1480,
  digest: 'sha256:one',
  created_by_person_id: OTHER,
  created_by_actor_id: OTHER,
  delegation_id: null,
  revision: '1',
  data: {},
  deleted_at: null,
  status: 'ready',
  modelEgress: true,
  providers: ['local'],
  handlesHealth: false,
  copiedFromVoice: null,
  archived_at: null,
  state: 'started',
  object_key: 'made-up',
  upload_id: 'made-up',
};
const SPINE = ['task', 'task_state', 'task_comment'].map((key) => ({ key, id: ID }));

interface Authority {
  readonly grant: boolean;
  readonly delegation: boolean;
}

/** A transaction whose last authority read finds `authority`, its one row changed by `over`. */
export function stub(
  authority: Authority,
  over: Readonly<Record<string, unknown>> = {},
): { readonly tx: TenantQuery; readonly asked: { delegation: number; grant: number } } {
  const asked = { delegation: 0, grant: 0 };
  const tx: TenantQuery = {
    businessId: ID,
    query: (sql: string) => {
      if (/ as live from public\.delegations/u.test(sql)) {
        asked.delegation += 1;
        return Promise.resolve([{ live: authority.delegation }]);
      }
      if (sql.includes('select true as covered')) {
        asked.grant += 1;
        return Promise.resolve(authority.grant ? [{ covered: true }] : []);
      }
      return Promise.resolve(sql.includes('from record_types') ? SPINE : [{ ...ROW, ...over }]);
    },
    // It holds when the work does; a fault leaves as it came.
    savepoint: async (work: (inner: TenantQuery) => Promise<unknown>) => {
      await work(tx);
      return true;
    },
  } as unknown as TenantQuery;
  return { tx, asked };
}

export const context = {
  session: { actorId: ID, personId: ID, roleKey: 'owner', loginId: ID },
  entryPoint: 'web',
  declaration: { name: 'review.pin_comment', collection: 'review', action: 'comment' },
} as unknown as CommandContext;

export const delegation = {
  id: ID,
  delegatePersonId: ID,
  mintedByActorId: ID,
  parentDelegationId: null,
  purposeScope: { kind: 'record', id: ID },
} as unknown as Delegation;
