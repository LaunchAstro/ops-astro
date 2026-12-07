// SPDX-License-Identifier: AGPL-3.0-only
//
// The contact commands' handlers (#2644; CS-7.10, CS-7.11, CS-7.12, CR-24):
// a contact added to a client (`record.create` of a person), their card
// changed (`record.update` of a person), their link ended (`record.unlink`)
// and brought back (`record.link`), and the main mark moved
// (`record.set_main_contact`). Each names the client: the envelope asks the
// caller's `record:write` at that client's party scope, and the store refuses
// a person this client does not hold, so a contact of client X is never
// reached through client Y. The first-client gate and repeat-safety on
// `operationId` are the envelope's, before and around these.
//
// An applied detail carries ids and the names of what changed, never a
// value: the values are read back through `record.get`, and the old and new
// values of a card change are kept by the store's change rows.

import {
  addContact,
  checkLines,
  endContact,
  isUuid,
  relinkContact,
  setMainContact,
  updateContact,
  type TenantQuery,
} from '../../../core-records/src/index.ts';
import { applied, refused, type HandlerOutcome } from './outcome.ts';
import { invalid } from './operands.ts';
import { refuseNotFound } from './refusal.ts';

/** Who sends a contact command, and whether as an agent under its delegation. */
export interface ContactCaller {
  readonly actorId: string;
  readonly byAgent: boolean;
}

interface ContactTarget {
  readonly clientId: string;
  readonly personId: string;
}

/** The client and person ids, lower-cased, or the refusal naming the one that is not an id. */
function targetOf(body: {
  readonly clientId: unknown;
  readonly personId?: unknown;
}): ContactTarget | HandlerOutcome {
  if (!isUuid(body.clientId)) return refused(refuseNotFound(['clientId']));
  if (body.personId !== undefined && !isUuid(body.personId)) {
    return refused(refuseNotFound(['personId']));
  }
  return {
    clientId: body.clientId.toLowerCase(),
    personId: typeof body.personId === 'string' ? body.personId.toLowerCase() : '',
  };
}

const isTarget = (value: ContactTarget | HandlerOutcome): value is ContactTarget =>
  'clientId' in value && 'personId' in value;

/** `record.create` of a person: a new contact of the client, with its card. */
export async function createContact(
  tx: TenantQuery,
  caller: ContactCaller,
  body: { readonly clientId: unknown; readonly fields: unknown; readonly main?: unknown },
): Promise<HandlerOutcome> {
  const target = targetOf(body);
  if (!isTarget(target)) return target;
  if (body.main !== undefined && typeof body.main !== 'boolean') {
    return refused(
      invalid('main', 'Send main as true to make this the main contact, or leave it out.'),
    );
  }
  const lines = checkLines(body.fields, true);
  if (!lines.ok) return refused(lines.refusal);
  const done = await addContact(tx, {
    clientId: target.clientId,
    ...caller,
    lines: lines.lines,
    main: body.main === true,
  });
  if (!done.ok) return refused(done.refusal);
  return applied(done.personId, done.revision, {
    type: 'person',
    clientId: target.clientId,
    personId: done.personId,
    fields: [...lines.lines.keys()],
    main: body.main === true,
  });
}

/** `record.update` of a person, through the client they are a contact of. */
export async function changeContact(
  tx: TenantQuery,
  caller: ContactCaller,
  body: {
    readonly clientId: unknown;
    readonly recordId: unknown;
    readonly expectedRevision: unknown;
    readonly fields: unknown;
  },
): Promise<HandlerOutcome> {
  const target = targetOf({ clientId: body.clientId, personId: body.recordId });
  if (!isTarget(target)) return target;
  const lines = checkLines(body.fields, false);
  if (!lines.ok) return refused(lines.refusal);
  const done = await updateContact(tx, {
    ...target,
    ...caller,
    expectedRevision: body.expectedRevision,
    lines: lines.lines,
  });
  if (!done.ok) return refused(done.refusal);
  return applied(target.personId, done.revision, {
    type: 'person',
    clientId: target.clientId,
    recordId: target.personId,
    version: done.revision,
    fields: done.changed.map((change) => change.key),
  });
}

/** `record.unlink`: the contact's link to this client ends; the person stays. */
export async function unlinkContact(
  tx: TenantQuery,
  caller: ContactCaller,
  body: { readonly clientId: unknown; readonly personId: unknown },
): Promise<HandlerOutcome> {
  const target = targetOf(body);
  if (!isTarget(target)) return target;
  const done = await endContact(tx, { ...target, ...caller });
  if (!done.ok) return refused(done.refusal);
  return applied(target.personId, null, { ...target, ended: true, wasMain: done.wasMain });
}

/** `record.link`: a person this client held before is its contact again. */
export async function linkContact(
  tx: TenantQuery,
  caller: ContactCaller,
  body: { readonly clientId: unknown; readonly personId: unknown; readonly role?: unknown },
): Promise<HandlerOutcome> {
  const target = targetOf(body);
  if (!isTarget(target)) return target;
  let role: string | null | undefined;
  if (body.role !== undefined) {
    const checked = checkLines({ role: body.role }, false);
    if (!checked.ok) return refused(checked.refusal);
    role = checked.lines.get('role')?.value ?? null;
  }
  const done = await relinkContact(tx, { ...target, ...caller, role });
  if (!done.ok) return refused(done.refusal);
  return applied(target.personId, null, { ...target, linked: done.changed });
}

/** `record.set_main_contact`: this contact is the client's main contact now. */
export async function makeMainContact(
  tx: TenantQuery,
  caller: ContactCaller,
  body: { readonly clientId: unknown; readonly personId: unknown },
): Promise<HandlerOutcome> {
  const target = targetOf(body);
  if (!isTarget(target)) return target;
  const done = await setMainContact(tx, { ...target, ...caller });
  if (!done.ok) return refused(done.refusal);
  return applied(target.personId, null, { ...target, main: true, moved: done.changed });
}
