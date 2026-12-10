// SPDX-License-Identifier: AGPL-3.0-only
import {
  heldScopes,
  subjectsOf,
  sessionEndedSince,
  standingOf,
  refuseCommand,
  type Session,
  type TenantQuery,
  type CommandRefusal,
  type ReferenceReader,
} from '../../../core-records/src/index.ts';
import { endedRefusal, standsAfterWaits } from '../commands/live-correction-standing.ts';

export async function referenceAccess(
  tx: TenantQuery,
  session: Session,
  action: 'read' | 'write' | 'manage',
): Promise<ReferenceReader | CommandRefusal> {
  const scopes = await heldScopes(tx, subjectsOf(session), { collection: 'questionnaire', action });
  if (scopes.length === 0)
    return refuseCommand('SCOPE_NOT_GRANTED', [], ['Ask for questionnaire access.']);
  return {
    personId: session.personId,
    ownOnly: session.roleKey === null,
    allClients: scopes.some((scope) => scope.kind === 'business'),
    clients: scopes.flatMap((scope) =>
      scope.kind === 'party' && scope.id !== null ? [scope.id] : [],
    ),
  };
}

export async function referenceStillAllowed(
  tx: TenantQuery,
  session: Session,
  clientId: string,
  action: 'read' | 'write' | 'manage',
): Promise<CommandRefusal | undefined> {
  const stood = await standsAfterWaits(tx, {
    partyId: clientId,
    covering: { subjects: subjectsOf(session), collection: 'questionnaire', action },
  });
  if (stood !== 'stands') return endedRefusal(stood, false);
  if (await sessionEndedSince(tx, session))
    return refuseCommand('AUTH_SESSION_EXPIRED', [], ['Sign in again.']);
  if (session.presented !== undefined) {
    const current = await standingOf(tx, session.presented, 'required');
    if ('refused' in current) return current;
  }
  return undefined;
}
