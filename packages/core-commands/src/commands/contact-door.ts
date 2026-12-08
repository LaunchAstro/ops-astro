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

import { isContactOf, isUuid, refuseCommand } from '../../../core-records/src/index.ts';
import type { CommandRefusal, TenantQuery } from '../../../core-records/src/index.ts';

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

/** The refusal when the person a contact command names is not the named client's contact. */
export async function refuseNotThisClientsContact(
  tx: TenantQuery,
  command: string,
  body: Body,
): Promise<CommandRefusal | undefined> {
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
