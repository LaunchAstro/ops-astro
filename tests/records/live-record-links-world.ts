// SPDX-License-Identifier: AGPL-3.0-only
//
// What the live record links proofs ask of the contacts world as the owner:
// the conformance set on a schema broken for one transaction, a client with
// one live and one ended contact, and a contact link's id, live or ended.
// Every name is made up.

import { expect } from 'vitest';
import { endContact } from '../../packages/core-records/src/people/contacts.ts';
import { domainModelConformance } from '../../packages/core-records/src/records/conformance.ts';
import type { AdminConnection } from '../../packages/core-records/src/tenancy/database.ts';
import type { Finding } from '../../packages/core-records/src/tenancy/conformance.ts';
import { add, call, clientWithRecord, inAlpha, theWorld } from './contacts-fixture.ts';

class Rollback extends Error {}

type Execute = AdminConnection['execute'];

/** Break the schema as the owner, ask the conformance set, and roll back. */
export async function whenTheSchemaIs(
  breakage: (execute: Execute) => Promise<void>,
): Promise<readonly Finding[]> {
  let seen: readonly Finding[] = [];
  try {
    await theWorld().db.admin.transaction(async (execute) => {
      await breakage(execute);
      seen = await domainModelConformance(execute);
      throw new Rollback();
    });
  } catch (error) {
    if (!(error instanceof Rollback)) throw error;
  }
  return seen;
}

/** A client with one live contact and one whose link has ended. */
export async function clientWithAnEndedContact(): Promise<{
  readonly clientId: string;
  readonly live: string;
  readonly ended: string;
}> {
  const clientId = await clientWithRecord(theWorld().alpha, theWorld().ada);
  const live = await add(clientId, { name: 'Iris Vale', role: 'Accounts' });
  const ended = await add(clientId, { name: 'Owen Marsh', role: 'Reception' });
  const done = await inAlpha(
    async (tx) => await endContact(tx, { ...call(clientId), personId: ended }),
  );
  expect(done.ok).toBe(true);
  return { clientId, live, ended };
}

/** The id of the contact link from a client to a person, live or ended, read as the owner. */
export async function linkOf(from: string, to: string): Promise<string> {
  const [row] = await theWorld().db.admin.execute<{ readonly id: string }>(
    `select id::text as id from public.record_links
      where link_type = 'contact' and from_record_id = $1 and to_record_id = $2`,
    [from, to],
  );
  return String(row?.id);
}

/** The objects the conformance set names when the schema is broken that way. */
export async function objectsWhenTheSchemaIs(
  breakage: (execute: Execute) => Promise<void>,
): Promise<string[]> {
  return (await whenTheSchemaIs(breakage)).map((finding) => finding.object);
}
