// SPDX-License-Identifier: AGPL-3.0-only
//
// `questionnaire.upgrade`: a client's brand voice answers moved to a later questionnaire
// release, the tracked action `questionnaire upgraded (from, to)`, audited. `questionnaire:manage`
// is asked of that client (party scope) by the envelope (`client-lookups.ts`): the owner's and
// administrators', or a teammate's granted it. An agent has no row for it and a client login's
// writes do not list it, so neither reaches it. The store locks the client, refuses an archived
// one, a release that is not released and one the client's answers cannot move to, and carries
// each answer whose question is unchanged onto a new record of the later release
// (`core-records/src/voice/upgrade-store.ts`). A resend of one `operationId` is the envelope's
// replay. The applied detail names the client, the record, the two versions and how many
// answers moved, never an answer.

import { isUuid, upgradeVoiceAnswers, type TenantQuery } from '../../../core-records/src/index.ts';
import type { CommandContext } from './context.ts';
import { applied, refused, type HandlerOutcome } from './outcome.ts';
import { invalid } from './operands.ts';
import { refuseNotFound } from './refusal.ts';
import type { RequestOf } from './handler-types.ts';

const CLIENT_FIX = 'Send clientId as a client’s id from client.list.';
const VERSION_FIX =
  'Send toVersion as a questionnaire release’s version, such as voice-2026-10-22-v5.';

export async function upgradeQuestionnaire(
  tx: TenantQuery,
  context: CommandContext,
  request: RequestOf<'questionnaire.upgrade'>,
): Promise<HandlerOutcome> {
  const { clientId, toVersion } = request;
  if (typeof clientId !== 'string') return refused(invalid('clientId', CLIENT_FIX));
  if (typeof toVersion !== 'string') return refused(invalid('toVersion', VERSION_FIX));
  if (!isUuid(clientId)) return refused(refuseNotFound(['clientId']));
  const target = clientId.toLowerCase();
  const moved = await upgradeVoiceAnswers(tx, {
    clientId: target,
    toVersion,
    actorId: context.session.actorId,
    operationId: request.operationId,
  });
  if (!moved.ok) return refused(moved.refusal);
  return applied(moved.recordId, moved.revision, {
    clientId: target,
    recordId: moved.recordId,
    fromVersion: moved.fromVersion,
    toVersion: moved.toVersion,
    carried: moved.carried,
    notCarried: moved.notCarried,
  });
}
