// SPDX-License-Identifier: AGPL-3.0-only
//
// The door's second question for a contact command (#2644): after the
// caller's grant (or an agent's delegation) has been asked at the client the
// body names, the person it names must be that client's contact, or nothing
// runs. A person is a contact of a client by a `contact` link from the
// client's record, live, or for `record.link` one this client held before;
// a teammate is never a contact, whatever links say. So `clientRecordId`
// never stands alone: it only picks among the clients the person is linked
// to, and a contact of client X named through client Y is refused
// CONTACT_NOT_OF_THIS_CLIENT here, before any handler, as are a made-up id,
// another business's person and the client record itself.
//
// The grant is asked first: a caller holding nothing at client Y learns
// nothing about who Y's contacts are, not even whether a person they reach
// through client X is also Y's. The handler asks the link again under the
// client's lock, so a link ended while this waited is refused too.
//
// #2646: `record.link` and `record.unlink` name either a person
// (`contactRecordId`) or a service (`serviceRecordId`), never both or
// neither. A service must be a live service record of this business, else
// SERVICE_NOT_FOUND here, before any handler: one answer for a made-up id,
// another business's service, a person and a client. #2928: or a client tag
// (`tagRecordId`), exactly one of the three; a tag must be a live client tag
// record of this business, else CLIENT_TAG_NOT_FOUND here, the one answer for
// a made-up id, another business's tag, a task tag, a service, a person and a
// client.

import {
  isClientTag,
  isContactOf,
  isService,
  isUuid,
  noClientTag,
  noService,
  refuseCommand,
} from '../../../core-records/src/index.ts';
import type { CommandRefusal, TenantQuery } from '../../../core-records/src/index.ts';
import { ONE_LINK_TARGET, notOneLinkTarget } from './operands.ts';

type Body = Readonly<Record<string, unknown>>;

/** The client and person a command names, and whether an ended link counts; or nothing to ask. */
function namedContact(
  command: string,
  body: Body,
): { readonly client: unknown; readonly person: unknown; readonly ended: boolean } | undefined {
  if (command === 'record.update') {
    if (body['clientRecordId'] === undefined) return undefined;
    return { client: body['clientRecordId'], person: body['recordId'], ended: false };
  }
  if (command === 'record.unlink' || command === 'record.set_main_contact') {
    return { client: body['recordId'], person: body['contactRecordId'], ended: false };
  }
  if (command === 'record.link') {
    return { client: body['recordId'], person: body['contactRecordId'], ended: true };
  }
  return undefined;
}

/** CONTACT_NOT_OF_THIS_CLIENT, naming the person field the command sent. */
export const notOfThisClient = (field: string): CommandRefusal =>
  refuseCommand(
    'CONTACT_NOT_OF_THIS_CLIENT',
    [field],
    ['This client has no contact with that id. Name the client the person is a contact of.'],
  );

/**
 * For a link command naming a service or (#2928) a client tag, its refusal
 * or `null` (it is this business's); `undefined` for a person.
 */
async function refuseLinkTarget(
  tx: TenantQuery,
  command: string,
  body: Body,
): Promise<CommandRefusal | null | undefined> {
  if (command !== 'record.link' && command !== 'record.unlink') return undefined;
  if (notOneLinkTarget(body)) return ONE_LINK_TARGET;
  const service = body['serviceRecordId'];
  if (service !== undefined) {
    if (!isUuid(service) || !(await isService(tx, service.toLowerCase()))) return noService();
    return null;
  }
  const tag = body['tagRecordId'];
  if (tag === undefined) return undefined;
  if (!isUuid(tag) || !(await isClientTag(tx, tag.toLowerCase()))) return noClientTag();
  return null;
}

/**
 * The refusal when the person a contact command names is not the named
 * client's contact, or (#2646) the service or (#2928) client tag a link
 * command names is not one of this business's.
 */
export async function refuseNotThisClientsContact(
  tx: TenantQuery,
  command: string,
  body: Body,
): Promise<CommandRefusal | undefined> {
  const target = await refuseLinkTarget(tx, command, body);
  if (target !== undefined) return target ?? undefined;
  const named = namedContact(command, body);
  if (named === undefined) return undefined;
  const field = command === 'record.update' ? 'recordId' : 'contactRecordId';
  if (!isUuid(named.client) || !isUuid(named.person)) return notOfThisClient(field);
  const holds = await isContactOf(
    tx,
    named.client.toLowerCase(),
    named.person.toLowerCase(),
    named.ended,
  );
  return holds ? undefined : notOfThisClient(field);
}
