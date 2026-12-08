// SPDX-License-Identifier: AGPL-3.0-only
//
// What the services proofs ask the C32 clients world over the real
// application (CS-7.7, R-CRM-4): a service is a record of the `service` type,
// made once per name by `record.create`; a client's service is a `service`
// link from the client's record to it, added by `record.link` and removed by
// `record.unlink`, each naming the client as `recordId` and the service as
// `serviceRecordId`. Every name is made up.

import { expect } from 'vitest';
import { harness, outcome } from '../authority/c32-clients-world.ts';
import { send, type Caller } from './client-contacts-commands-world.ts';

/** The refusal for a service this business does not hold (absent, foreign, or not a service). */
export const NO_SERVICE = { status: 404, code: 'SERVICE_NOT_FOUND' };

type Body = Readonly<Record<string, unknown>>;

/** Each service command's path and body, by what it does. */
export const SERVICE = {
  make: (name: unknown): readonly [string, Body] => [
    '/record/create',
    { type: 'service', fields: { name } },
  ],
  link: (clientId: string, serviceId: string): readonly [string, Body] => [
    '/record/link',
    { recordId: clientId, serviceRecordId: serviceId },
  ],
  unlink: (clientId: string, serviceId: string): readonly [string, Body] => [
    '/record/unlink',
    { recordId: clientId, serviceRecordId: serviceId },
  ],
} as const;

/** The two commands that name a client and a service. */
export const LINK_COMMANDS = (
  clientId: string,
  serviceId: string,
): readonly (readonly [string, readonly [string, Body]])[] => [
  ['record.link', SERVICE.link(clientId, serviceId)],
  ['record.unlink', SERVICE.unlink(clientId, serviceId)],
];

/** The record id an applied `record.create` of a service answers. */
export const serviceIdOf = (answer: { readonly body: Body }): string =>
  String((answer.body['detail'] as Record<string, unknown>)['recordId']);

/** A service made by Ada (or `caller`); the create must apply. */
export async function makeService(name: string, caller: Caller = {}): Promise<string> {
  const answer = await send(SERVICE.make(name), caller);
  expect(outcome(answer), `make ${name}`).toEqual({ status: 200, code: 'ok' });
  return serviceIdOf(answer);
}

/** A service linked to a client by Ada (or `caller`); the link must apply. */
export async function linkService(
  clientId: string,
  serviceId: string,
  caller: Caller = {},
): Promise<void> {
  const answer = await send(SERVICE.link(clientId, serviceId), caller);
  expect(outcome(answer), `link ${serviceId}`).toEqual({ status: 200, code: 'ok' });
}

const SERVICE_TABLES = [
  'records',
  'record_links',
  'record_types',
  'field_defs',
  'clients',
] as const;

/**
 * Every row of every business in each table a service command may touch, as
 * one digest per table: a refusal leaves each as it was. The audit trail is
 * left out, because a refusal is itself audited.
 */
export const stored = async (): Promise<readonly unknown[]> =>
  await Promise.all(
    SERVICE_TABLES.map(
      async (table) =>
        await harness.world.db.admin.execute(
          `select md5(coalesce(string_agg(t::text, '|' order by t::text), '')) as digest
             from public.${table} t`,
        ),
    ),
  );

export interface ServiceRow {
  readonly service: string;
  readonly name: string;
}

/** Every service linked to one client, by name. */
export const servicesOf = async (clientId: string): Promise<readonly ServiceRow[]> =>
  await harness.world.db.admin.execute<ServiceRow>(
    `select l.to_record_id::text as service, r.data->>'name' as name
       from public.record_links l
       join public.records r on r.business_id = l.business_id and r.id = l.to_record_id
      where l.link_type = 'service' and l.from_record_id = $1
      order by lower(r.data->>'name'), l.to_record_id`,
    [clientId],
  );

/** A service record's type and stored name, or undefined when there is none. */
export async function serviceRecord(
  serviceId: string,
): Promise<{ readonly type: string; readonly data: unknown } | undefined> {
  const [row] = await harness.world.db.admin.execute<{
    readonly type: string;
    readonly data: unknown;
  }>(
    `select t.key as type, r.data
       from public.records r
       join public.record_types t on t.business_id = r.business_id and t.id = r.record_type_id
      where r.id = $1 and r.deleted_at is null`,
    [serviceId],
  );
  return row;
}
