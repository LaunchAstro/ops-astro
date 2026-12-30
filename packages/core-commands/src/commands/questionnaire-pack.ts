// SPDX-License-Identifier: AGPL-3.0-only
//
// `voice_pack.publish` (#2739, spec #2711): the brand voice pack the operator prepared by hand,
// published onto its client, audited. `questionnaire:manage` is asked of that client (party
// scope) by the envelope (`client-lookups.ts`): the owner's and administrators', or a teammate's
// granted it. An agent has no row for it and a client login's writes do not list it, so neither
// reaches it.
//
// The client is locked first. Then the pack must be made from what the client holds now: the
// latest submission still matches the answers, as `questionnaire.handoff` asks, and the
// package's fingerprint is the one those answers and the hand-over's reference files give. The parts
// and samples are checked against the release that was submitted. The applied detail names the
// client, the pack, the round and the version, and a refusal names a field: neither carries any
// of the pack.
//
// The pack is also filed as an ordinary page in the client's Docs folder (#2934), in the same
// transaction, which asks the publisher's `docs:write` too: a publish that cannot make its page
// writes no pack. The team edits that page; what the client reads never changes by it.

import {
  BRAND_VOICE_FORM,
  DOCS_BODY_LIMIT,
  fileVoicePackPage,
  holdPackClient,
  isUuid,
  packContentOf,
  packPageBody,
  packPageTitle,
  publishVoicePack,
  questionnaireRelease,
  type TenantQuery,
} from '../../../core-records/src/index.ts';
import { readHandoffReferences } from '../reads/handoff-references.ts';
import { submittedSnapshot, type SubmittedSnapshot } from '../reads/handoff-snapshot.ts';
import { packFingerprint } from '../reads/questionnaire-fingerprint.ts';
import { readQuestionnaire } from '../reads/questionnaire-read.ts';
import type { CommandContext } from './context.ts';
import { NOT_GRANTED, writerOf } from './docs.ts';
import type { RequestOf } from './handler-types.ts';
import { invalid } from './operands.ts';
import { applied, refused, type HandlerOutcome } from './outcome.ts';
import { isCommandRefusal, refuseCommand, refuseNotFound, type CommandRefusal } from './refusal.ts';

const FIXES = {
  clientId: 'Send clientId as a client’s id from client.list.',
  round: 'Send round as 0 for the first pack, or one more than the latest for a refined one.',
  fingerprint: 'Send fingerprint as questionnaire.handoff gave it with the answers.',
  parts: `Shorten the parts: together they make one Docs page of at most ${DOCS_BODY_LIMIT} characters.`,
} as const;

const FINGERPRINT = /^[0-9a-f]{64}$/u;

const SOURCE_CHANGED = refuseCommand(
  'VOICE_PACK_SOURCE_CHANGED',
  ['fingerprint'],
  [
    'An answer, a reference file or its notes changed after this pack was prepared.',
    'Send questionnaire.handoff again and prepare the pack from what it gives.',
  ],
);

const MOST_ROUNDS = 1000;
const isRound = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= MOST_ROUNDS;

interface PackOperands {
  readonly clientId: string;
  readonly round: number;
  readonly fingerprint: string;
}

/** The operands that are read before the client is, or the refusal naming the first wrong one. */
function operandsOf(request: RequestOf<'voice_pack.publish'>): PackOperands | CommandRefusal {
  const { clientId, round, fingerprint } = request;
  if (typeof clientId !== 'string') return invalid('clientId', FIXES.clientId);
  if (!isUuid(clientId)) return refuseNotFound(['clientId']);
  if (!isRound(round)) return invalid('round', FIXES.round);
  if (typeof fingerprint !== 'string' || !FINGERPRINT.test(fingerprint))
    return invalid('fingerprint', FIXES.fingerprint);
  return { clientId: clientId.toLowerCase(), round, fingerprint };
}

/** The submission the pack must be made from, as it stands now, or why it is not the one named. */
async function sourceOf(
  tx: TenantQuery,
  context: CommandContext,
  { clientId, fingerprint }: PackOperands,
): Promise<SubmittedSnapshot | CommandRefusal> {
  const read = await readQuestionnaire(tx, true, clientId, true);
  if (isCommandRefusal(read)) return read;
  const submission = submittedSnapshot(read.questionnaire);
  if (isCommandRefusal(submission)) return submission;

  // The hand-over's own reader, so both count the same files whatever it leaves out.
  const files = await readHandoffReferences(tx, context.session, clientId);
  if (isCommandRefusal(files)) return files;
  const now = packFingerprint({
    clientId,
    version: submission.version,
    answers: submission.answers,
    references: files.references,
  });
  return now === fingerprint ? submission : SOURCE_CHANGED;
}

export async function publishPack(
  tx: TenantQuery,
  context: CommandContext,
  request: RequestOf<'voice_pack.publish'>,
): Promise<HandlerOutcome> {
  const operands = operandsOf(request);
  if (isCommandRefusal(operands)) return refused(operands);
  const { clientId: target, round } = operands;

  const held = await holdPackClient(tx, target);
  if (held !== undefined) return refused(held);
  const submission = await sourceOf(tx, context, operands);
  if (isCommandRefusal(submission)) return refused(submission);

  const release = questionnaireRelease(BRAND_VOICE_FORM, submission.version);
  // A release this build does not hold is never ready, so its submission was refused above.
  if (release === undefined) throw new Error('voice_pack.publish: the submitted release is gone');
  const checked = packContentOf(request.parts, request.samples, release.definition);
  if (!checked.ok) return refused(invalid(checked.field, checked.fix));
  const body = packPageBody(checked.content.parts);
  if (body.length > DOCS_BODY_LIMIT) return refused(invalid('parts', FIXES.parts));

  const published = await publishVoicePack(tx, {
    ...operands,
    version: submission.version,
    submissionId: submission.submissionId,
    content: checked.content,
    actorId: context.session.actorId,
    operationId: request.operationId,
  });
  if (!published.ok) return refused(published.refusal);
  const page = await fileVoicePackPage(tx, writerOf(context), {
    clientId: target,
    voicePackId: published.packId,
    title: packPageTitle(round),
    body,
  });
  if (page.kind === 'not-granted') return NOT_GRANTED;
  return applied(target, null, {
    clientId: target,
    packId: published.packId,
    pageId: page.pageId,
    round,
    version: submission.version,
  });
}
