// SPDX-License-Identifier: AGPL-3.0-only
//
// `record.create` (C41-A, U38, RC-13): a new client, as `client.create` makes one; the detail carries ids alone.
// #2644: or a person, a contact of a client (`contact-handlers.ts`). #2646: or a service the
// business sells, its name once per business whatever its case, never an agent's. Or a
// client's tag by name, the business's tag of that name taken or made (`client-tag-handlers.ts`),
// asked of that client and an agent's under its delegation, as a contact is.

import {
  CLIENT_NAME_MOST,
  CLIENT_TAG_TYPE_KEY,
  createClient,
  createService,
  PERSON_TYPE_KEY,
  SERVICE_NAME_MOST,
  SERVICE_TYPE_KEY,
  type TenantQuery,
} from '../../../core-records/src/index.ts';
import { createContact, personCaller } from './contact-handlers.ts';
import { clientTagManagementLost } from './client-tag-authority.ts';
import { createClientTag } from './client-tag-handlers.ts';
import type { CommandContext } from './context.ts';
import { refuseCommand } from './refusal.ts';
import { applied, refused, type HandlerOutcome } from './outcome.ts';

const CLIENT_TYPE_KEY = 'client';

const FIXES: Readonly<Record<string, string>> = {
  type: 'Send type as client or service, or as person or client_tag with the clientRecordId of the client it is for.',
  clientRecordId: 'Send clientRecordId only with type person: a client is made on its own.',
  agent: 'An agent makes a person, with the clientRecordId of the client they are a contact of.',
  fields: `Send fields as { name }: the client name, 1 to ${String(CLIENT_NAME_MOST)} characters.`,
  service: `Send fields as { name }: the service name, 1 to ${String(SERVICE_NAME_MOST)} characters.`,
};

const invalid = (field: string, fix = FIXES[field]): HandlerOutcome =>
  refused(refuseCommand('FIELD_VALUE_INVALID', [field], [fix ?? '']));

// jsonb and Postgres text refuse a NUL, and jsonb a lone surrogate.
const UNSTORABLE = /[\0\p{Surrogate}]/u;

export function textOf(value: unknown, most: number): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (text.length === 0 || text.length > most || UNSTORABLE.test(text)) return null;
  return text;
}

/** #2646: a service of the business's, asked of the business; the store refuses a taken name. */
async function createServiceRecord(
  tx: TenantQuery,
  fields: Readonly<Record<string, unknown>>,
): Promise<HandlerOutcome> {
  const name = textOf(fields['name'], SERVICE_NAME_MOST);
  if (Object.keys(fields).length !== 1 || name === null) return invalid('fields', FIXES['service']);
  const made = await createService(tx, name);
  if (!made.ok) return refused(made.refusal);
  return applied(made.recordId, null, { recordId: made.recordId, type: SERVICE_TYPE_KEY });
}

/**
 * A new client; or (#2644) a person, a contact of the client named in
 * `clientRecordId`. A client is never made through another client: a body
 * naming one was asked of that client, not of the business; nor by an agent.
 */
export async function createRecord(
  tx: TenantQuery,
  context: CommandContext,
  request: {
    readonly type?: unknown;
    readonly clientRecordId?: string;
    readonly main?: unknown;
    readonly fields: Readonly<Record<string, unknown>>;
  },
): Promise<HandlerOutcome> {
  if (request.type === PERSON_TYPE_KEY && request.clientRecordId !== undefined) {
    return await createContact(tx, personCaller(context), request);
  }
  if (request.type === CLIENT_TAG_TYPE_KEY && request.clientRecordId !== undefined) {
    return await createClientTag(
      tx,
      personCaller(context),
      request,
      async () => await clientTagManagementLost(tx, context.session),
    );
  }
  // An agent never makes a client: a standing credential reaches this command for a contact
  // only, and is refused before a name is read, so a taken name is never told apart.
  if (context.session.credentialScope !== undefined) return invalid('type', FIXES['agent']);
  if (request.clientRecordId !== undefined) return invalid('clientRecordId');
  if (request.type === SERVICE_TYPE_KEY) return await createServiceRecord(tx, request.fields);
  if (request.type !== CLIENT_TYPE_KEY) return invalid('type');
  const keys = Object.keys(request.fields);
  const name = textOf(request.fields['name'], CLIENT_NAME_MOST);
  if (keys.length !== 1 || name === null) return invalid('fields');
  const made = await createClient(tx, name, context.session.actorId);
  if (!made.ok) return refused(made.refusal);
  return applied(made.value, null, { recordId: made.value, type: CLIENT_TYPE_KEY });
}
