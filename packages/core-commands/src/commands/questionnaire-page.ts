// SPDX-License-Identifier: AGPL-3.0-only
//
// `voice_pack.publish_page` (#4234, spec #2711): a client's voice pack page, edited in Docs, made
// the client's next round. It is the only way an edit reaches the client.
//
// The client is the one the page's own key names, never one the caller sends, and
// `questionnaire:manage` is asked of that client by the envelope (`client-lookups.ts`): a page that is
// no voice pack's, a copy included, and one out of the caller's reach are an id naming nothing. The
// page is published only while it lies in that client's folder, on the version named and against the pack
// named, so what is published is what was seen beside what it was seen beside. A round's number would
// not say that: each questionnaire release counts its rounds from 0.
//
// The client is locked first, then the page, as a publish and a save lock them. The samples, their
// ids and what the round was made from are the last round's own; only the parts come from the page.
// The round answers no request of the client's, and the new round files a page of its own. Neither a
// refusal nor the applied detail carries any of the text.

import {
  DOCS_BODY_LIMIT,
  fileVoicePackPage,
  holdPackClient,
  holdPackPage,
  isUuid,
  latestVoicePack,
  packPageBody,
  packPageTitle,
  publishEditedPack,
  readPackPage,
  type LatestVoicePack,
  type PackPage,
  type TenantQuery,
} from '../../../core-records/src/index.ts';
import type { CommandContext } from './context.ts';
import { NOT_GRANTED, writerOf } from './docs.ts';
import type { RequestOf } from './handler-types.ts';
import { invalid } from './operands.ts';
import { applied, refused, type HandlerOutcome } from './outcome.ts';
import { editedPackOf, type EditedPack } from './questionnaire-page-text.ts';
import { isCommandRefusal, refuseCommand, refuseNotFound, type CommandRefusal } from './refusal.ts';

export const NO_PAGE: CommandRefusal = refuseNotFound(['pageId']);

const MOVED = refuseCommand(
  'VOICE_PACK_PAGE_MOVED',
  ['pageId'],
  ['Move the page back into its client’s folder in Docs, then publish it.'],
);

const UNCHANGED = refuseCommand(
  'VOICE_PACK_PAGE_UNCHANGED',
  ['pageId'],
  ['The page says what the client’s latest round says, so there is nothing to publish.'],
);

const STALE = refuseCommand(
  'VERSION_STALE',
  ['expectedVersion'],
  ['The page changed since you read it. Read what changed again, then publish.'],
);

const OVERTAKEN = refuseCommand(
  'VERSION_STALE',
  ['packId'],
  ['Another round was published since you read what changed. Read it again, then publish.'],
);

const PACK_FIX = 'Send packId as voice_pack.page gave it with what changed.';
const VERSION_FIX = 'Send expectedVersion as the version of the page you read.';
const TOO_LONG = `Shorten the parts: together they make one Docs page of at most ${DOCS_BODY_LIMIT} characters.`;

/** The page held against its client's latest round, for the preview and the publish alike. */
export async function judgedPage(
  tx: TenantQuery,
  page: PackPage,
): Promise<{ readonly latest: LatestVoicePack; readonly edited: EditedPack } | CommandRefusal> {
  if (!page.inFolder) return MOVED;
  const latest = await latestVoicePack(tx, page.clientId);
  // The page's own pack stands while the page does, so its client always has one.
  if (latest === undefined) throw new Error('a voice pack page: its client has no pack');
  const edited = editedPackOf(latest.parts, page.body);
  return isCommandRefusal(edited) ? edited : { latest, edited };
}

export async function publishPage(
  tx: TenantQuery,
  context: CommandContext,
  request: RequestOf<'voice_pack.publish_page'>,
): Promise<HandlerOutcome> {
  const { pageId, expectedVersion, packId: seenBeside } = request;
  if (typeof expectedVersion !== 'number' || !Number.isSafeInteger(expectedVersion))
    return refused(invalid('expectedVersion', VERSION_FIX));
  if (!isUuid(seenBeside)) return refused(invalid('packId', PACK_FIX));
  const named = typeof pageId === 'string' ? await readPackPage(tx, pageId) : undefined;
  if (named === undefined) return refused(NO_PAGE);
  const { clientId } = named;
  const held = await holdPackClient(tx, clientId);
  if (held !== undefined) return refused(held.code === 'NOT_FOUND' ? NO_PAGE : held);
  const page = await holdPackPage(tx, pageId);
  if (page === undefined) return refused(NO_PAGE);
  if (page.version !== expectedVersion) return refused(STALE);
  const judged = await judgedPage(tx, page);
  if (isCommandRefusal(judged)) return refused(judged);
  if (judged.latest.packId !== seenBeside.toLowerCase()) return refused(OVERTAKEN);
  const { parts, changes } = judged.edited;
  if (changes.length === 0) return refused(UNCHANGED);
  const body = packPageBody(parts);
  if (body.length > DOCS_BODY_LIMIT) return refused(invalid('pageId', TOO_LONG));

  const published = await publishEditedPack(tx, {
    clientId,
    latest: judged.latest,
    parts,
    actorId: context.session.actorId,
    operationId: request.operationId,
  });
  if (!published.ok) return refused(published.refusal);
  const { packId, round } = published;
  const filed = await fileVoicePackPage(tx, writerOf(context), {
    clientId,
    voicePackId: packId,
    title: packPageTitle(round),
    body,
  });
  if (filed.kind === 'not-granted') return NOT_GRANTED;
  const { version } = judged.latest;
  return applied(clientId, null, { clientId, packId, pageId: filed.pageId, round, version });
}
