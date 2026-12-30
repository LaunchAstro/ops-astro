// SPDX-License-Identifier: AGPL-3.0-only
//
// The whole of a read call: open the transaction, set the business, resolve the
// login, then read.
//
// It is `withSession`, the same entry the commands use, and that is the point
// rather than a convenience. The business comes from the caller's path and is
// verified against the login mapping inside the transaction; the actor is the
// server's; and the grant check in `runRead` happens in that same transaction,
// so a grant revoked a moment ago bites on this call rather than soon.
//
// A login that resolves to no standing never reaches a read at all: it is
// `AUTH_NO_MEMBERSHIP` from the resolution, which is a refusal and not an empty
// list. Standing is a membership, or for an external party a live share (R4).
// That is what arms `session.capabilities`, the one read that asks the grant
// model nothing, and this entry is where standing is established rather than
// assumed.
//
// Nothing here branches on which read it is. Every read added to
// `reads/requests.ts` and served in `reads/dispatch.ts` reaches the database
// through this one function, so arming a new one is a declaration and a case
// rather than a fourth place to edit.

import {
  accessEndedSince,
  standingOf,
  withSession,
  withStanding,
} from '../../../core-records/src/index.ts';
import type { BusinessId, Database, VerifiedSubject } from '../../../core-records/src/index.ts';
import type { TenantQuery } from '../../../core-records/src/index.ts';
import { asCallerVisible, isCommandRefusal, type CommandRefusal } from '../commands/refusal.ts';
import { refuseCommand } from '../commands/refusal.ts';
import type { ReadRequest, ReadResult } from './requests.ts';
import { admitRead, runRead, serveUnaudited } from './dispatch.ts';
import { isInternalReader } from './tasks.ts';

export async function executeRead(
  database: Database,
  businessId: BusinessId,
  presented: VerifiedSubject,
  request: ReadRequest,
): Promise<ReadResult | CommandRefusal> {
  if (SNAPSHOT_READS.has(request.read)) {
    const read = await snapshotRead(database, businessId, presented, request);
    return isCommandRefusal(read) ? asCallerVisible(read) : read;
  }
  const outcome = await withSession(
    database,
    businessId,
    presented,
    async (tx, session) => await runRead(tx, session, request),
  );
  if (isCommandRefusal(outcome)) return asCallerVisible(outcome);
  return outcome;
}

const SNAPSHOT = { isolation: 'repeatable read' } as const;

/**
 * The reads served from one snapshot. `task.read` (contract T5); `session.portal`, whose answer
 * is the face a sign-in lands in; and `questionnaire.get` and `voice_pack.get`, a client's
 * pages. Each judges standing, asks its grant and reads its rows at one instant: a revoke that
 * commits before it is refused, and one that commits after it leaves an answer that was true at
 * that instant.
 */
const SNAPSHOT_READS: ReadonlySet<ReadRequest['read']> = new Set([
  'task.read',
  'session.portal',
  'questionnaire.get',
  'voice_pack.get',
]);

// A snapshot read (`SNAPSHOT_READS`): charged read committed, served repeatable
// read with standing asked again (a 40001 serves once more, then refuses), audited read committed,
// as the chain locks then reads its head (a refusal with step 1's session). No answer leaves first.
async function snapshotRead(
  database: Database,
  businessId: BusinessId,
  presented: VerifiedSubject,
  request: ReadRequest,
): Promise<ReadResult | CommandRefusal> {
  const first = await withSession(database, businessId, presented, (_tx, s) => Promise.resolve(s));
  if ('refused' in first) return first;
  const view = async (tx: TenantQuery) => {
    const session = await standingOf(tx, presented, 'required');
    if ('refused' in session) return session;
    const served = await serveUnaudited(tx, session, request);
    if (request.read !== 'task.read') return { session, served };
    // The snapshot transaction's own time, which only a task read's audit row may name.
    const [at] = await tx.query<{ readonly served_at: Date }>('select now() as served_at');
    return { session, served: { ...served, servedAt: at?.served_at } };
  };
  const serve = async () =>
    await database.withBusiness(businessId, view, SNAPSHOT).catch((cause: unknown) => {
      if ((cause as { readonly code?: unknown }).code !== '40001') throw cause;
    });
  const viewed = (await serve()) ?? (await serve());
  const lost = (outcome: CommandRefusal) => ({
    session: first,
    served: { outcome, subjectRecordId: null },
  });
  const { session, served } =
    viewed === undefined
      ? lost(refuseCommand('VERSION_STALE', [], ['Read again.']))
      : 'refused' in viewed
        ? lost(viewed)
        : viewed;
  return await database.withBusiness(businessId, (tx) => runRead(tx, session, request, served));
}

/** Where an admission is asked: when a stream is opened, or again on it. */
export type AdmissionAt = 'door' | 'recheck';

/**
 * Whether the session may make each read, as `executeRead` would decide it,
 * in one transaction and without serving or auditing any of them.
 *
 * For the live channel, whose checks show the person nothing (C4 live-sync 6).
 * At the `door` the login is resolved as every request's is, and its one
 * authentication attempt is recorded; a `recheck` resolves the same standing
 * and records nothing. A refused login is the one answer for every read, as is one ended since it
 * resolved, read once more after them all (`accessEndedSince`).
 */
export async function admitReads(
  database: Database,
  businessId: BusinessId,
  presented: VerifiedSubject,
  requests: readonly ReadRequest[],
  at: AdmissionAt,
): Promise<readonly Admission[] | CommandRefusal> {
  const within = at === 'door' ? withSession : withStanding;
  const outcome = await within(database, businessId, presented, async (tx, session) => {
    const admissions: Admission[] = [];
    for (const request of requests) {
      // eslint-disable-next-line no-await-in-loop -- one transaction, one statement at a time.
      const admitted = await admitRead(tx, session, request);
      admissions.push(
        isCommandRefusal(admitted)
          ? asCallerVisible(admitted)
          : { ...admitted, personId: session.personId },
      );
    }
    // After every admission's grant reads: a login ended since it resolved gets the one refusal.
    return (await accessEndedSince(tx, session)) ?? admissions;
  });
  return isCommandRefusal(outcome) ? asCallerVisible(outcome) : outcome;
}

/** Who a live-channel caller is, for presence (C2): staff or not, and the name teammates see. */
export interface Viewer {
  readonly personId: string;
  readonly name: string;
  readonly staff: boolean;
}

/**
 * The caller's standing, resolved as a `recheck` resolves it: nothing is
 * recorded. For presence on a stream already admitted at the door, and for
 * the presence routes, which show nothing and store nothing (C2).
 */
export async function viewerOf(
  database: Database,
  businessId: BusinessId,
  presented: VerifiedSubject,
): Promise<Viewer | CommandRefusal> {
  const outcome = await withStanding(database, businessId, presented, async (tx, session) => {
    const [person] = await tx.query<{ readonly display_name: string }>(
      'select display_name from public.people where business_id = $1 and id = $2',
      [tx.businessId, session.personId],
    );
    return {
      personId: session.personId,
      name: person?.display_name ?? '',
      staff: isInternalReader(session.roleKey),
    };
  });
  return isCommandRefusal(outcome) ? asCallerVisible(outcome) : outcome;
}

/** One read admitted, the record it is about and the person it admitted; or the refusal it would have met. */
export type Admission =
  { readonly recordId: string | undefined; readonly personId: string } | CommandRefusal;
