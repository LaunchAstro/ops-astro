// SPDX-License-Identifier: AGPL-3.0-only

import {
  checkAuthority,
  OPERATIONS_MANAGE,
  resolveLogin,
  standingOf,
  subjectsOf,
  type Session,
  type TenantQuery,
  type VerifiedSubject,
} from '../../packages/core-records/src/index.ts';
import { sessionEndedHeld } from '../../packages/core-records/src/identity/sessions.ts';

const HELD_GRANTS = `
  with recursive held as (
    select id, parent_grant_id from public.grants
     where subject_id = any($1::uuid[]) and collection = $2 and action = $3 and revoked_at is null
    union
    select g.id, g.parent_grant_id from public.grants g join held h on g.id = h.parent_grant_id
  )
  select id from public.grants where id in (select id from held) order by id for share`;

/** Rejudge held authority without taking another lock or recording another sign-in. */
export async function operatorStillStanding(
  tx: TenantQuery,
  held: Session,
  presented: VerifiedSubject,
): Promise<Session | undefined> {
  const now = await standingOf(tx, presented, 'required');
  if ('refused' in now || now.personId !== held.personId || now.actorId !== held.actorId)
    return undefined;
  const decision = await checkAuthority(tx, subjectsOf(now), {
    ...OPERATIONS_MANAGE,
    scope: { kind: 'business', id: null },
  });
  return decision.ok ? now : undefined;
}

/** Hold the grant ancestry; session keys are held separately after the caller takes its audit chain. */
export async function holdOperatorGrants(
  tx: TenantQuery,
  personId: string,
  presented: VerifiedSubject,
): Promise<Session | undefined> {
  const session = await resolveLogin(tx, presented);
  if ('refused' in session || session.personId !== personId) return undefined;
  await tx.query(HELD_GRANTS, [
    subjectsOf(session).map((subject) => subject.id),
    OPERATIONS_MANAGE.collection,
    OPERATIONS_MANAGE.action,
  ]);
  return await operatorStillStanding(tx, session, presented);
}

/** The agent-login tool's original grant/session hold and post-wait judgement. */
export async function stillOperator(
  tx: TenantQuery,
  personId: string,
  presented: VerifiedSubject,
): Promise<Session | undefined> {
  const session = await holdOperatorGrants(tx, personId, presented);
  if (session === undefined || (await sessionEndedHeld(tx, presented))) return undefined;
  return await operatorStillStanding(tx, session, presented);
}
