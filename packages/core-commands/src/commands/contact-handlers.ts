// SPDX-License-Identifier: AGPL-3.0-only
//
// The contact commands' handlers (#2644; CS-7.10, CS-7.11, CS-7.12, CR-24),
// by the spec's names: a contact added to a client (`record.create` of a
// person, the client in `clientRecordId`), their card changed (`record.update`
// of a person, the same), their link ended (`record.unlink`) and brought back
// (`record.link`), and the main mark moved (`record.set_main_contact`), these
// three naming the client record as `recordId` and the person as `contactRecordId`.
// The door asks the caller's `record:write` at that client's party scope and
// then that the person is its contact (`contact-door.ts`); the store asks
// again under the client's lock, so a contact of client X is never reached
// through client Y. The first-client gate and repeat-safety on `operationId`
// are the envelope's, before and around these.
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
import type { CommandContext } from './context.ts';
import type { RequestOf } from './handler-types.ts';
import { notOfThisClient } from './contact-door.ts';

/** Who sends a contact command, and whether as an agent under its delegation. */
export interface ContactCaller {
  readonly actorId: string;
  readonly byAgent: boolean;
}

/**
 * The caller on the person envelope: a person's, or a standing agent
 * credential's (API-2), which is an agent's and meets "no agent edits".
 */
export const personCaller = (context: CommandContext): ContactCaller => ({
  actorId: context.session.actorId,
  byAgent: context.session.credentialScope !== undefined,
});

interface ContactTarget {
  readonly clientId: string;
  readonly personId: string;
}

/** The client and person ids, lower-cased, or the refusal naming the one that is not an id. */
function targetOf(
  client: unknown,
  person?: unknown,
  personField = 'personId',
): ContactTarget | HandlerOutcome {
  if (!isUuid(client)) return refused(refuseNotFound(['clientRecordId']));
  if (person !== undefined && !isUuid(person)) return refused(notOfThisClient(personField));
  return {
    clientId: client.toLowerCase(),
    personId: typeof person === 'string' ? person.toLowerCase() : '',
  };
}

const isTarget = (value: ContactTarget | HandlerOutcome): value is ContactTarget =>
  'clientId' in value && 'personId' in value;

/** The ids an applied link command answers with: the client record and the person. */
const linkDetail = (target: ContactTarget): Record<string, string> => ({
  recordId: target.clientId,
  contactRecordId: target.personId,
});

/** `record.create` of a person: a new contact of the client, with its card. */
export async function createContact(
  tx: TenantQuery,
  caller: ContactCaller,
  body: { readonly clientRecordId?: unknown; readonly fields: unknown; readonly main?: unknown },
): Promise<HandlerOutcome> {
  const target = targetOf(body.clientRecordId);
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
    clientRecordId: target.clientId,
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
    readonly operationId: string;
    readonly clientRecordId?: unknown;
    readonly recordId: unknown;
    readonly expectedRevision?: unknown;
    readonly fields: unknown;
  },
): Promise<HandlerOutcome> {
  const target = targetOf(body.clientRecordId, body.recordId, 'recordId');
  if (!isTarget(target)) return target;
  const lines = checkLines(body.fields, false);
  if (!lines.ok) return refused(lines.refusal);
  const done = await updateContact(tx, {
    ...target,
    ...caller,
    expectedRevision: body.expectedRevision,
    lines: lines.lines,
    operationId: body.operationId,
  });
  if (!done.ok) return refused(done.refusal);
  return applied(target.personId, done.revision, {
    type: 'person',
    clientRecordId: target.clientId,
    recordId: target.personId,
    version: done.revision,
    fields: done.changed.map((change) => change.key),
  });
}

/** `record.unlink`: the contact's link to this client ends; the person stays. */
export async function unlinkContact(
  tx: TenantQuery,
  caller: ContactCaller,
  body: { readonly recordId: unknown; readonly contactRecordId: unknown },
): Promise<HandlerOutcome> {
  const target = targetOf(body.recordId, body.contactRecordId, 'contactRecordId');
  if (!isTarget(target)) return target;
  const done = await endContact(tx, { ...target, ...caller });
  if (!done.ok) return refused(done.refusal);
  return applied(target.personId, null, {
    ...linkDetail(target),
    ended: true,
    wasMain: done.wasMain,
  });
}

/** `record.link`: a person this client held before is its contact again. */
export async function linkContact(
  tx: TenantQuery,
  caller: ContactCaller,
  body: { readonly recordId: unknown; readonly contactRecordId: unknown; readonly role?: unknown },
): Promise<HandlerOutcome> {
  const target = targetOf(body.recordId, body.contactRecordId, 'contactRecordId');
  if (!isTarget(target)) return target;
  let role: string | null | undefined;
  if (body.role !== undefined) {
    const checked = checkLines({ role: body.role }, false);
    if (!checked.ok) return refused(checked.refusal);
    role = checked.lines.get('role')?.value ?? null;
  }
  const done = await relinkContact(tx, { ...target, ...caller, role });
  if (!done.ok) return refused(done.refusal);
  return applied(target.personId, null, { ...linkDetail(target), linked: done.changed });
}

/** `record.set_main_contact`: this contact is the client's main contact now. */
export async function makeMainContact(
  tx: TenantQuery,
  caller: ContactCaller,
  body: { readonly recordId: unknown; readonly contactRecordId: unknown },
): Promise<HandlerOutcome> {
  const target = targetOf(body.recordId, body.contactRecordId, 'contactRecordId');
  if (!isTarget(target)) return target;
  const done = await setMainContact(tx, { ...target, ...caller });
  if (!done.ok) return refused(done.refusal);
  return applied(target.personId, null, {
    ...linkDetail(target),
    main: true,
    moved: done.changed,
  });
}

/** The link commands on the person envelope, each the handler table's shape. */
export const recordLink = async (
  tx: TenantQuery,
  context: CommandContext,
  request: RequestOf<'record.link'>,
): Promise<HandlerOutcome> => await linkContact(tx, personCaller(context), request);

export const recordUnlink = async (
  tx: TenantQuery,
  context: CommandContext,
  request: RequestOf<'record.unlink'>,
): Promise<HandlerOutcome> => await unlinkContact(tx, personCaller(context), request);

export const recordSetMainContact = async (
  tx: TenantQuery,
  context: CommandContext,
  request: RequestOf<'record.set_main_contact'>,
): Promise<HandlerOutcome> => await makeMainContact(tx, personCaller(context), request);
