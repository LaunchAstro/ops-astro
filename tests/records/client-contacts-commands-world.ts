// SPDX-License-Identifier: AGPL-3.0-only
//
// What the contacts proofs ask the C32 clients world over the real
// application: each contact command by a person, or by an agent under a
// delegation minted for the client's record; every stored row a refusal must
// leave alone; and what a contact is made of (its person, its identifiers, its
// links, and any login, membership or grant it must never have). The names
// are the spec's: `record.create` of a person and `record.update` of one name
// the client in `clientRecordId`; `record.link`, `record.unlink` and
// `record.set_main_contact` name it as `recordId` and the person as
// `contactRecordId`. Either way the door asks the caller's grants at that client, an
// agent's delegation is checked on that client's record, and the person must
// be linked to it. Every name is made up.

import { randomUUID } from 'node:crypto';
import { expect } from 'vitest';
import { DELEGATION_HEADER } from '../../packages/core-wire/src/surface.ts';
import { agentPath, bearer, call, type Answer } from '../acceptance/world.ts';
import { as, harness, outcome } from '../authority/c32-clients-world.ts';

/** The refusal for a person this client does not hold (absent, foreign, ended or another's). */
export const NOT_OF_THIS_CLIENT = { status: 404, code: 'CONTACT_NOT_OF_THIS_CLIENT' };

type Body = Readonly<Record<string, unknown>>;

/** Each contact command's path and body, by what it does. */
export const CONTACT = {
  add: (clientId: string, fields: Body, main?: boolean): readonly [string, Body] => [
    '/record/create',
    { type: 'person', clientRecordId: clientId, fields, ...(main === undefined ? {} : { main }) },
  ],
  update: (
    clientId: string,
    personId: string,
    expectedRevision: unknown,
    fields: Body,
  ): readonly [string, Body] => [
    '/record/update',
    { recordId: personId, clientRecordId: clientId, expectedRevision, fields },
  ],
  link: (clientId: string, personId: string, role?: string): readonly [string, Body] => [
    '/record/link',
    { recordId: clientId, contactRecordId: personId, ...(role === undefined ? {} : { role }) },
  ],
  unlink: (clientId: string, personId: string): readonly [string, Body] => [
    '/record/unlink',
    { recordId: clientId, contactRecordId: personId },
  ],
  main: (clientId: string, personId: string): readonly [string, Body] => [
    '/record/set_main_contact',
    { recordId: clientId, contactRecordId: personId },
  ],
} as const;

/** The four commands that name a person, each on one client and one person. */
export const PERSON_COMMANDS = (
  clientId: string,
  personId: string,
): readonly (readonly [string, readonly [string, Body]])[] => [
  ['record.update', CONTACT.update(clientId, personId, 1, { job_title: 'Owner' })],
  ['record.link', CONTACT.link(clientId, personId)],
  ['record.unlink', CONTACT.unlink(clientId, personId)],
  ['record.set_main_contact', CONTACT.main(clientId, personId)],
];

export interface Caller {
  readonly token?: string;
  readonly key?: string;
  readonly operationId?: string;
}

/** One contact command by a person (Ada unless `caller` says otherwise). */
export const send = async (
  [path, body]: readonly [string, Body],
  caller: Caller = {},
): Promise<Answer> =>
  await as(
    path,
    { operationId: caller.operationId ?? randomUUID(), ...body },
    caller.token ?? harness.world.ada.token,
    caller.key ?? 'alpha',
  );

/** One contact command by the world's agent under `credential`. */
export const sendAsAgent = async (
  credential: string,
  [path, body]: readonly [string, Body],
): Promise<Answer> =>
  await call(
    harness.world.api,
    agentPath('alpha', path),
    { operationId: randomUUID(), ...body },
    { ...bearer(harness.world.agent.token), [DELEGATION_HEADER]: credential },
  );

/** The person id an applied `record.create` of a person answers. */
export const personIdOf = (answer: Answer): string =>
  String((answer.body['detail'] as Record<string, unknown>)['personId']);

/** The tables a contact is written to, and those it must never reach. */
const CONTACT_TABLES = [
  'people',
  'records',
  'record_links',
  'person_identifiers',
  'record_field_changes',
  'memberships',
  'grants',
  'person_logins',
] as const;

/**
 * Every row of every business in each table a contact command may touch, as
 * one digest per table: a refusal leaves each as it was. The audit trail is
 * left out, because a refusal is itself audited.
 */
export const stored = async (): Promise<readonly unknown[]> =>
  await Promise.all(
    CONTACT_TABLES.map(
      async (table) =>
        await harness.world.db.admin.execute(
          `select md5(coalesce(string_agg(t::text, '|' order by t::text), '')) as digest
             from public.${table} t`,
        ),
    ),
  );

export interface LinkRow {
  readonly person: string;
  readonly role: string | null;
  readonly main: boolean;
  readonly live: boolean;
}

/** Every contact link of one client, oldest first. */
export const linksOf = async (clientId: string): Promise<readonly LinkRow[]> =>
  await harness.world.db.admin.execute<LinkRow>(
    `select to_record_id::text as person, role, is_main as main, ended_at is null as live
       from public.record_links
      where link_type = 'contact' and from_record_id = $1
      order by started_at, id`,
    [clientId],
  );

export interface IdentifierRow {
  readonly kind: string;
  readonly value: string;
  readonly source: string;
  readonly state: string;
  readonly retired: boolean;
}

/** Every identifier on one person, oldest first; those seen at once by kind. */
export const identifiersOf = async (personId: string): Promise<readonly IdentifierRow[]> =>
  await harness.world.db.admin.execute<IdentifierRow>(
    `select kind, observed_value as value, source_system as source, review_state as state,
            retired_at is not null as retired
       from public.person_identifiers where person_id = $1 order by first_observed_at, kind, id`,
    [personId],
  );

/** Whether a person can sign in or act: a login, a membership, an actor or a grant. */
export async function accessOf(personId: string): Promise<Readonly<Record<string, number>>> {
  const [row] = await harness.world.db.admin.execute<Record<string, number>>(
    `select (select count(*)::int from public.person_logins where person_id = $1) as logins,
            (select count(*)::int from public.memberships where person_id = $1) as memberships,
            (select count(*)::int from public.actors where person_id = $1) as actors,
            (select count(*)::int from public.grants g
              where g.subject_id = $1
                 or g.subject_id in (select id from public.actors where person_id = $1)) as grants`,
    [personId],
  );
  return row ?? {};
}

/** A contact added to `clientId` by Ada (or `caller`); the add must apply. */
export async function addTo(
  clientId: string,
  fields: Body,
  main?: boolean,
  caller: Caller = {},
): Promise<string> {
  const answer = await send(CONTACT.add(clientId, fields, main), caller);
  expect(outcome(answer), `add ${String(fields['name'])}`).toEqual({ status: 200, code: 'ok' });
  return personIdOf(answer);
}

/** The person record's revision now. */
export async function revisionOf(personId: string): Promise<number> {
  const [row] = await harness.world.db.admin.execute<{ readonly revision: string }>(
    'select revision::text as revision from public.records where id = $1',
    [personId],
  );
  return Number(row?.revision);
}

/** The tracked actions of one command about one record, oldest first. */
export const actionsOf = async (
  command: string,
  recordId: string,
): Promise<readonly Record<string, unknown>[]> =>
  await harness.world.db.admin.execute(
    `select outcome, actor_id::text as actor from public.audit_events
      where business_id = $1 and command = $2 and subject_record_id = $3 order by seq`,
    [harness.world.alpha, command, recordId],
  );

/** One contact command on the agent route under a standing credential (API-2), no delegation. */
export const sendWithCredential = async (
  secret: string,
  [path, body]: readonly [string, Body],
): Promise<Answer> =>
  await call(
    harness.world.api,
    agentPath('alpha', path),
    { operationId: randomUUID(), ...body },
    bearer(secret),
  );
