// SPDX-License-Identifier: AGPL-3.0-only
//
// #1277: what a hosted page's Realtime token may list for the board, asked as
// the board's live stream asks it (`live-join.ts`), in one transaction through
// `withSession`, so an ended session, a deactivated identity or a revoked
// grant refuses or drops the topic at the next mint.
//
// The board's channel topics are the scopes the person reads tasks in now
// (`readScopes`): the whole business (`board`), or each client (`party:`),
// each granted task (`task:`) and each granted map (`map:`, its tickets);
// every conversation the person is in and may chat in now
// (`currentConversations`); their own `person:` topic and the `settings`.
// Names are ids alone; the API adds the `live:<business>:` prefix.

import {
  currentConversations,
  EFFECTIVE_GRANTS,
  readScopes,
  withSession,
} from '../../../core-records/src/index.ts';
import type {
  BusinessId,
  Database,
  TenantQuery,
  VerifiedSubject,
} from '../../../core-records/src/index.ts';
import {
  asCallerVisible,
  isCommandRefusal,
  refuseNotFound,
  type CommandRefusal,
} from '../commands/refusal.ts';
import { readCapabilities } from './capabilities.ts';
import { isInternalReader } from './tasks.ts';

export interface LiveStanding {
  readonly personId: string;
  /** The board's topics, when the board was asked for. */
  readonly board?: readonly string[];
  /**
   * The earliest expiry, in whole seconds, of the grants a listed topic can
   * stand on (task reads and chat), or null when none of them expires.
   */
  readonly expiresAt: number | null;
}

/** The task-type records among `ids` that are maps. */
async function mapsAmong(tx: TenantQuery, ids: readonly string[]): Promise<readonly string[]> {
  if (ids.length === 0) return [];
  const rows = await tx.query<{ readonly id: string }>(
    `select r.id::text as id from public.records r
       join public.record_types t on t.business_id = r.business_id and t.id = r.record_type_id
        and t.key = 'task'
      where r.business_id = $1 and r.id = any($2::uuid[]) and r.deleted_at is null
        and r.data ->> 'type' = 'map'`,
    [tx.businessId, ids],
  );
  return rows.map((row) => row.id);
}

/** The earliest expiry of the person's task-read and chat grants, walked as every check walks them. */
async function earliestExpiry(tx: TenantQuery, personId: string): Promise<number | null> {
  const [row] = await tx.query<{ readonly at: string | null }>(
    `${EFFECTIVE_GRANTS}
     select floor(extract(epoch from min(e.expires_at)))::bigint::text as at
       from effective e
      where e.business_id = $1 and e.expires_at is not null
        and ((e.collection = 'task' and e.action = 'read') or e.collection = 'chat')
        and ((e.subject_kind = 'person' and e.subject_id = $2)
             or (e.subject_kind = 'actor' and e.subject_id in (
                   select a.id from public.actors a
                    where a.business_id = $1 and a.person_id = $2 and a.kind = 'person'
                      and a.active)))`,
    [tx.businessId, personId],
  );
  return row?.at === null || row?.at === undefined ? null : Number(row.at);
}

/**
 * Whether this sign-in may hold any live topic here, as the board's stream
 * asks (a person inside the business holding a grant), and with `board` the
 * board's own topics; refused as the stream's join is refused.
 */
export async function liveStanding(
  database: Database,
  businessId: BusinessId,
  presented: VerifiedSubject,
  board: boolean,
): Promise<LiveStanding | CommandRefusal> {
  const outcome = await withSession(database, businessId, presented, async (tx, session) => {
    if (!isInternalReader(session.roleKey)) return refuseNotFound();
    if ((await readCapabilities(tx, session)).grants.length === 0) return refuseNotFound();
    const { personId } = session;
    const expiresAt = await earliestExpiry(tx, personId);
    if (!board) return { personId, expiresAt };
    const { business, records, parties } = await readScopes(tx, personId);
    const scoped = business
      ? ['board']
      : [
          ...parties.map((party) => `party:${party}`),
          ...records.map((record) => `task:${record}`),
          ...(await mapsAmong(tx, records)).map((map) => `map:${map}`),
        ];
    const chats = [...(await currentConversations(tx, 'any', personId))].map(
      (id) => `conversation:${id}`,
    );
    return {
      personId,
      expiresAt,
      board: [...scoped, ...chats.toSorted(), `person:${personId}`, 'settings'],
    };
  });
  return isCommandRefusal(outcome) ? asCallerVisible(outcome) : outcome;
}
