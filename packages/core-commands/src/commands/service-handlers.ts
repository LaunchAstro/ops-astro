// SPDX-License-Identifier: AGPL-3.0-only
//
// A client's services (#2646; CS-7.7, R-CRM-4) on #2644's link commands:
// `record.link` and `record.unlink` naming the client record as `recordId`
// and a service record as `serviceRecordId` add the service to the client
// and remove it; naming a person as `contactRecordId` they keep a contact,
// as before. The door asks the caller's `record:write` (or an agent's
// delegation) at that client, then that the service is one of this
// business's (`contact-door.ts`), so a service is never named across
// businesses; the store asks the client's switches again under its lock.
// The audit event keeps who added or removed which service on which client;
// the applied detail carries ids and whether anything changed, never a name.
// #2928: naming a client tag as `tagRecordId` they add and remove the tag
// (`client-tag-handlers.ts`).

import { addService, removeService, type TenantQuery } from '../../../core-records/src/index.ts';
import { applied, refused, type HandlerOutcome } from './outcome.ts';
import { linkClientTag, unlinkClientTag } from './client-tag-handlers.ts';
import type { CommandContext } from './context.ts';
import type { RequestOf } from './handler-types.ts';
import {
  linkContact,
  personCaller,
  unlinkContact,
  type ContactCaller,
} from './contact-handlers.ts';

interface ServiceBody {
  readonly recordId: unknown;
  readonly serviceRecordId?: unknown;
  readonly contactRecordId?: unknown;
  readonly tagRecordId?: unknown;
  readonly role?: unknown;
}

/** The client and service, lower-cased; the door has checked both are ids. */
const targetOf = (body: ServiceBody) => ({
  clientId: String(body.recordId).toLowerCase(),
  serviceId: String(body.serviceRecordId).toLowerCase(),
});

/** `record.link` of a service: the client takes it. */
export async function linkService(
  tx: TenantQuery,
  caller: ContactCaller,
  body: ServiceBody,
): Promise<HandlerOutcome> {
  const target = targetOf(body);
  const done = await addService(tx, { ...target, ...caller });
  if (!done.ok) return refused(done.refusal);
  return applied(target.clientId, null, {
    recordId: target.clientId,
    serviceRecordId: target.serviceId,
    linked: done.changed,
  });
}

/** `record.unlink` of a service: the client no longer takes it; the service stays. */
export async function unlinkService(
  tx: TenantQuery,
  caller: ContactCaller,
  body: ServiceBody,
): Promise<HandlerOutcome> {
  const target = targetOf(body);
  const done = await removeService(tx, { ...target, ...caller });
  if (!done.ok) return refused(done.refusal);
  return applied(target.clientId, null, {
    recordId: target.clientId,
    serviceRecordId: target.serviceId,
    removed: done.changed,
  });
}

/** A link command to a service, a client tag or a contact, by which one the body names. */
export const linkEither = async (
  tx: TenantQuery,
  caller: ContactCaller,
  body: ServiceBody,
): Promise<HandlerOutcome> => {
  if (body.serviceRecordId !== undefined) return await linkService(tx, caller, body);
  if (body.tagRecordId !== undefined) return await linkClientTag(tx, caller, body);
  return await linkContact(tx, caller, { ...body, contactRecordId: body.contactRecordId });
};

export const unlinkEither = async (
  tx: TenantQuery,
  caller: ContactCaller,
  body: ServiceBody,
): Promise<HandlerOutcome> => {
  if (body.serviceRecordId !== undefined) return await unlinkService(tx, caller, body);
  if (body.tagRecordId !== undefined) return await unlinkClientTag(tx, caller, body);
  return await unlinkContact(tx, caller, { ...body, contactRecordId: body.contactRecordId });
};

/** The link commands on the person envelope, each the handler table's shape. */
export const recordLink = async (
  tx: TenantQuery,
  context: CommandContext,
  request: RequestOf<'record.link'>,
): Promise<HandlerOutcome> => await linkEither(tx, personCaller(context), request);

export const recordUnlink = async (
  tx: TenantQuery,
  context: CommandContext,
  request: RequestOf<'record.unlink'>,
): Promise<HandlerOutcome> => await unlinkEither(tx, personCaller(context), request);
