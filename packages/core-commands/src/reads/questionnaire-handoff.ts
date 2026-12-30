// SPDX-License-Identifier: AGPL-3.0-only
import {
  checkAuthority,
  heldScopes,
  isUuid,
  isStaff,
  lockAccess,
  lockHandoffClient,
  subjectsOf,
  type Session,
  type TenantQuery,
} from '../../../core-records/src/index.ts';
import type { QuestionnaireHandoffResult } from '../../../core-wire/src/index.ts';
import { invalid } from '../commands/operands.ts';
import {
  isCommandRefusal,
  refuseCommand,
  refuseNotFound,
  type CommandRefusal,
} from '../commands/refusal.ts';
import type { HandoffOperands } from './client-read-operands.ts';
import { readHandoffReferences, type HandoffReferencesReader } from './handoff-references.ts';
import { submittedSnapshot } from './handoff-snapshot.ts';
import { packFingerprint } from './questionnaire-fingerprint.ts';
import { readQuestionnaire } from './questionnaire-read.ts';
import { readWebsiteQuestionnaire } from './questionnaire-website-read.ts';
import type { ReadRow } from './read-row.ts';
import { isInternalReader } from './tasks.ts';

const KEY = { collection: 'questionnaire', action: 'manage' } as const;
const NO_GRANT = refuseCommand(
  'SCOPE_NOT_GRANTED',
  [],
  ['Ask a teammate who can manage this questionnaire.'],
);

/** Why the caller may not manage this client's questionnaire, or undefined: a staff member's key. */
export async function managesQuestionnaire(
  tx: TenantQuery,
  session: Session,
  clientId: string,
): Promise<CommandRefusal | undefined> {
  if (!isInternalReader(session.roleKey)) return NO_GRANT;
  const subjects = subjectsOf(session);
  const asked = await checkAuthority(tx, subjects, {
    ...KEY,
    scope: { kind: 'party', id: clientId },
  });
  if (!(await isStaff(tx, session.personId))) return NO_GRANT;
  if (asked.ok) return undefined;
  return (await heldScopes(tx, subjects, KEY)).length === 0
    ? NO_GRANT
    : refuseNotFound(['clientId']);
}

export async function serveQuestionnaireHandoff(
  tx: TenantQuery,
  session: Session,
  { clientId, form }: HandoffOperands,
  references: HandoffReferencesReader = readHandoffReferences,
): Promise<QuestionnaireHandoffResult | CommandRefusal> {
  const denied = await managesQuestionnaire(tx, session, clientId);
  if (denied !== undefined) return denied;
  await lockAccess(tx, 'shared');
  if (!(await lockHandoffClient(tx, clientId))) return refuseNotFound(['clientId']);
  const afterWait = await managesQuestionnaire(tx, session, clientId);
  if (afterWait !== undefined) return afterWait;
  const read =
    form === 'website_onboarding'
      ? await readWebsiteQuestionnaire(tx, clientId, true)
      : await readQuestionnaire(tx, true, clientId, true);
  if (isCommandRefusal(read)) return read;
  const submission = submittedSnapshot(read.questionnaire);
  if (isCommandRefusal(submission)) return submission;
  const manifest = await references(tx, session, clientId);
  if (isCommandRefusal(manifest)) return manifest;
  if (manifest.references.some((reference) => reference.clientId !== clientId))
    return refuseCommand(
      'REFERENCE_READ_UNAVAILABLE',
      [],
      ['References could not be verified for this client.'],
    );
  const afterReferences = await managesQuestionnaire(tx, session, clientId);
  if (afterReferences !== undefined) return afterReferences;
  const handoff = { clientId, form, submission, ...manifest };
  if (form !== 'brand_voice') return { ok: true, handoff };
  const { version, answers } = submission;
  const { references: files } = manifest;
  const fingerprint = packFingerprint({ clientId, version, answers, references: files });
  return { ok: true, handoff: { ...handoff, fingerprint } };
}

export const QUESTIONNAIRE_HANDOFF_READS: {
  readonly 'questionnaire.handoff': ReadRow<'questionnaire.handoff'>;
} = {
  'questionnaire.handoff': {
    identifiers: ['clientId'],
    parse: ({ clientId, form }) => {
      if (!isUuid(clientId))
        return {
          ok: false,
          refusal: invalid('clientId', 'Send clientId as a client’s id from client.list.'),
        };
      if (form !== undefined && form !== 'brand_voice' && form !== 'website_onboarding') {
        return {
          ok: false,
          refusal: invalid('form', 'Send form as brand_voice or website_onboarding.'),
        };
      }
      return {
        ok: true,
        operands: { clientId: clientId.toLowerCase(), form: form ?? 'brand_voice' },
      };
    },
    spine: false,
    authority: 'holds-any-grant',
    outsiderNotFound: false,
    disclosed: (answer) => ('handoff' in answer ? answer.handoff.clientId : undefined),
    serve: serveQuestionnaireHandoff,
  },
};
