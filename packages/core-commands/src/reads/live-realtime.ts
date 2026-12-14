// SPDX-License-Identifier: AGPL-3.0-only
//
// #1277: what a hosted page's Realtime token may list, asked as today's live
// streams ask it, in ONE transaction through `withSession`: the board's
// standing (`live-join.ts`), each task's `task.execution` admission (the task
// stream's) and each conversation's (`admitConversations`'). One transaction
// means one session and one person: a token's `sub` and every topic it lists
// were admitted for the same person.
//
// The board's channel topics are the scopes the person reads tasks in now
// (`readScopes`): the whole business (`board`), or each client (`party:`),
// each granted task (`task:`) and each granted map (`map:`, its tickets);
// every conversation the person is in and may chat in now
// (`currentConversations`); their own `person:` topic and the `settings`.
// Names are ids alone; the API adds the `live:<business>:` prefix.
//
// Two reads come last, after every admission. The grants' earliest expiry is
// read from every grant still live when the transaction began, so a grant that
// admitted a topic and expired while the mint ran still caps the token (in the
// past: nothing is signed). And the login is resolved again: an ended access,
// a deactivated identity or a login now mapped to another person refuses.

import {
  currentConversations,
  readScopes,
  standingOf,
  withSession,
} from '../../../core-records/src/index.ts';
import type {
  BusinessId,
  Database,
  Session,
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
import { admitRead } from './dispatch.ts';
import { heard } from './live-chat.ts';
import type { ReadRequest } from './requests.ts';
import { isInternalReader } from './tasks.ts';
import { domainAdmissions } from './live-domains.ts';

/** What the page asks for: the board, and the tasks and conversations it names. */
export interface LiveAsk {
  readonly board: boolean;
  readonly tasks: readonly string[];
  readonly conversations: readonly string[];
  readonly domains?: readonly string[];
}

export interface LiveAdmitted {
  readonly personId: string;
  readonly domains: ReadonlyMap<string, readonly string[]>;
  /** The board's topics, when the board was asked for. */
  readonly board?: readonly string[];
  /** The asked tasks and conversations admitted. */
  readonly tasks: ReadonlySet<string>;
  readonly conversations: ReadonlySet<string>;
  /**
   * The earliest expiry, in whole seconds, of the grants a listed topic can
   * stand on (task reads and chat), or null when none of them expires.
   */
  readonly expiresAt: number | null;
}

/** One task's admission inside the transaction: `dispatch.ts`'s `admitRead` (a test hands in its own). */
export type TaskAdmission = (
  tx: TenantQuery,
  session: Session,
  request: ReadRequest,
) => Promise<{ readonly recordId: string | undefined } | CommandRefusal>;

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

/**
 * The earliest expiry of the person's grants live when the
 * transaction began (`now()`), however many have expired since; revoked ones
 * aside. A delegated grant never outlives its parent (`effective.ts`), so its
 * own expiry is the bound.
 */
async function earliestExpiry(tx: TenantQuery, personId: string): Promise<number | null> {
  const [row] = await tx.query<{ readonly at: string | null }>(
    `select floor(extract(epoch from min(g.expires_at)))::bigint::text as at
       from public.grants g
      where g.business_id = $1 and g.revoked_at is null
        and g.expires_at is not null and g.expires_at > now()
        and ((g.subject_kind = 'person' and g.subject_id = $2)
             or (g.subject_kind = 'actor' and g.subject_id in (
                   select a.id from public.actors a
                    where a.business_id = $1 and a.person_id = $2 and a.kind = 'person')))`,
    [tx.businessId, personId],
  );
  return row?.at === null || row?.at === undefined ? null : Number(row.at);
}

/** The asked tasks `admit` admits for this session. */
async function tasksAdmitted(
  tx: TenantQuery,
  session: Session,
  tasks: readonly string[],
  admit: TaskAdmission,
): Promise<ReadonlySet<string>> {
  const admitted = new Set<string>();
  for (const recordId of tasks) {
    // eslint-disable-next-line no-await-in-loop -- one transaction, one statement at a time.
    const answer = await admit(tx, session, { read: 'task.execution', recordId });
    if (!isCommandRefusal(answer) && answer.recordId === recordId) admitted.add(recordId);
  }
  return admitted;
}

/** The board's own topics for this person. */
async function boardTopics(tx: TenantQuery, personId: string): Promise<readonly string[]> {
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
  return [...scoped, ...chats.toSorted(), `person:${personId}`, 'settings'];
}

/**
 * Whether this sign-in may hold any live topic here, as the board's stream
 * asks (a person inside the business holding a grant), and which of the asked
 * topics each check admits; refused as the stream's join is refused.
 */
export async function liveAdmissions(
  database: Database,
  businessId: BusinessId,
  presented: VerifiedSubject,
  ask: LiveAsk,
  admit: TaskAdmission = admitRead,
): Promise<LiveAdmitted | CommandRefusal> {
  const outcome = await withSession(database, businessId, presented, async (tx, session) => {
    // Outside parties stay refused until #3183's receiver role is on main (#3265):
    // every live token is an `authenticated` session to the project key set.
    if (!isInternalReader(session.roleKey)) return refuseNotFound();
    if ((await readCapabilities(tx, session)).grants.length === 0) return refuseNotFound();
    const { personId } = session;
    const domains = await domainAdmissions(tx, session, ask.domains ?? []);
    const tasks = await tasksAdmitted(tx, session, ask.tasks, admit);
    const conversations =
      ask.conversations.length === 0
        ? new Set<string>()
        : await heard(tx, session, ask.conversations);
    const board = ask.board ? await boardTopics(tx, personId) : undefined;
    const expiresAt = await earliestExpiry(tx, personId);
    const still = await standingOf(tx, presented, 'required');
    if ('refused' in still) return still;
    if (still.personId !== personId) return refuseNotFound();
    return {
      personId,
      expiresAt,
      tasks,
      conversations,
      domains,
      ...(board === undefined ? {} : { board }),
    };
  });
  return isCommandRefusal(outcome) ? asCallerVisible(outcome) : outcome;
}
