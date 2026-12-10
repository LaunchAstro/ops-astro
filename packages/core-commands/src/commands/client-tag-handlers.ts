// SPDX-License-Identifier: AGPL-3.0-only
//
// A client's tags on the record commands:
// `record.create` of type `client_tag` names the client (`clientRecordId`)
// and a tag name, and the client takes the business's tag of that name, made
// first when there is none; `record.link` and `record.unlink` naming the
// client as `recordId` and a tag as `tagRecordId` add a tag the business has
// and remove one. The door asks the caller's `record:write` (or an agent's
// delegation) at that client first, then that a named tag is one of this
// business's client tags (`contact-door.ts`); the store asks the client's
// archive and "no agent edits" switches again under its lock, before
// anything is written. The audit event keeps who changed which tag on which
// client; the applied detail carries ids and what changed, never a name.

import {
  CLIENT_TAG_NAME_MOST,
  addClientTag,
  addClientTagNamed,
  removeClientTag,
  changeClientTag,
  type TenantQuery,
} from '../../../core-records/src/index.ts';
import { applied, refused, type HandlerOutcome } from './outcome.ts';
import { refuseCommand, refuseNotFound } from './refusal.ts';
import type { CommandRefusal } from './refusal.ts';
import type { Handler } from './handler-types.ts';
import { clientTagManagementLost } from './client-tag-authority.ts';
import type { ContactCaller } from './contact-handlers.ts';

// A tag name is one line with no control character, as a task tag's (0081),
// and storable: jsonb refuses a lone surrogate.
// oxlint-disable-next-line no-control-regex -- control characters are what it refuses
const UNFIT = /[\u0000-\u001F\u007F\p{Surrogate}]/u;

const BAD_NAME = refuseCommand(
  'FIELD_VALUE_INVALID',
  ['fields'],
  [
    `Send fields as { name }: the tag name, 1 to ${String(CLIENT_TAG_NAME_MOST)} characters on one line.`,
  ],
);

const BAD_RENAME_NAME = refuseCommand(
  'FIELD_VALUE_INVALID',
  ['name'],
  [`Send name as the tag name, 1 to ${String(CLIENT_TAG_NAME_MOST)} characters on one line.`],
);

/** A tag name as sent, trimmed, or null when it is not one. */
function tagNameOf(fields: unknown): string | null {
  if (typeof fields !== 'object' || fields === null) return null;
  const sent = fields as Readonly<Record<string, unknown>>;
  if (Object.keys(sent).length !== 1) return null;
  if (typeof sent['name'] !== 'string') return null;
  const name = sent['name'].trim();
  if (name.length === 0 || name.length > CLIENT_TAG_NAME_MOST || UNFIT.test(name)) return null;
  return name;
}

/**
 * `record.create` of a client tag: the client named takes the business's tag
 * of that name in any letter case, made first when the business has none.
 */
export async function createClientTag(
  tx: TenantQuery,
  caller: ContactCaller,
  request: { readonly clientRecordId?: unknown; readonly fields?: unknown },
  authoriseCreate?: () => Promise<CommandRefusal | undefined>,
): Promise<HandlerOutcome> {
  if (typeof request.clientRecordId !== 'string') {
    return refused(refuseNotFound(['clientRecordId']));
  }
  const name = tagNameOf(request.fields);
  if (name === null) return refused(BAD_NAME);
  const clientId = request.clientRecordId.toLowerCase();
  const done = await addClientTagNamed(tx, { clientId, ...caller }, name, authoriseCreate);
  if (!done.ok) return refused(done.refusal);
  return {
    ...applied(clientId, null, {
      recordId: done.tagId,
      clientRecordId: clientId,
      made: done.made,
      linked: done.linked,
    }),
    ...(done.made && authoriseCreate !== undefined ? { lastCheck: authoriseCreate } : {}),
  };
}

interface TagBody {
  readonly recordId: unknown;
  readonly tagRecordId?: unknown;
}

/** The client and tag, lower-cased; the door has checked both are ids. */
const targetOf = (body: TagBody) => ({
  clientId: String(body.recordId).toLowerCase(),
  tagId: String(body.tagRecordId).toLowerCase(),
});

/** `record.link` of a client tag: the client carries it. */
export async function linkClientTag(
  tx: TenantQuery,
  caller: ContactCaller,
  body: TagBody,
): Promise<HandlerOutcome> {
  const target = targetOf(body);
  const done = await addClientTag(tx, { ...target, ...caller });
  if (!done.ok) return refused(done.refusal);
  return applied(target.clientId, null, {
    recordId: target.clientId,
    tagRecordId: target.tagId,
    linked: done.changed,
  });
}

/** `record.unlink` of a client tag: the client no longer carries it; the tag stays. */
export async function unlinkClientTag(
  tx: TenantQuery,
  caller: ContactCaller,
  body: TagBody,
): Promise<HandlerOutcome> {
  const target = targetOf(body);
  const done = await removeClientTag(tx, { ...target, ...caller });
  if (!done.ok) return refused(done.refusal);
  return applied(target.clientId, null, {
    recordId: target.clientId,
    tagRecordId: target.tagId,
    removed: done.changed,
  });
}

/** The vocabulary commands are person-only, business-wide writes on the tag itself. */
export const manageClientTag: Handler<'client_tag.rename' | 'client_tag.delete'> = async (
  tx,
  context,
  request,
) => {
  const lost = () => clientTagManagementLost(tx, context.session);
  const denied = await lost();
  if (denied !== undefined) return refused(denied);
  const name = request.command === 'client_tag.rename' ? tagNameOf({ name: request.name }) : null;
  if (request.command === 'client_tag.rename' && name === null) return refused(BAD_RENAME_NAME);
  const tagId = request.tagRecordId.toLowerCase();
  const changed = await changeClientTag(tx, {
    tagId,
    actorId: context.session.actorId,
    expectedRevision: request.expectedRevision,
    name,
  });
  if (!changed.ok) return refused(changed.refusal);
  return {
    ...applied(tagId, changed.newRevision, {
      tagRecordId: tagId,
      oldRevision: changed.oldRevision,
      newRevision: changed.newRevision,
      clientRecordIds: changed.clientRecordIds,
    }),
    carried: changed.clientRecordIds.map((recordId) => ({ recordId })),
    lastCheck: lost,
  };
};
