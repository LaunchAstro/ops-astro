// SPDX-License-Identifier: AGPL-3.0-only
//
// The shared world of the record shape suites: a database migrated from empty
// (or its template), and two made-up businesses that each install the
// `agency` preset's client type by making a client. Each suite builds its own.

import { randomUUID } from 'node:crypto';
import { CLIENT_FIELDS } from '../../packages/core-records/src/clients/client-fields.ts';
import { domainModelConformance } from '../../packages/core-records/src/records/conformance.ts';
import { readFieldDefinitions } from '../../packages/core-records/src/records/field-store.ts';
import type { Finding } from '../../packages/core-records/src/tenancy/conformance.ts';
import type { TenantQuery } from '../../packages/core-records/src/tenancy/database.ts';
import { createFreshDatabase, type FreshDatabase } from '../support/fresh-database.ts';
import { insertActor, insertBusiness, insertPerson } from '../identity/fixture.ts';

export interface ShapeBusiness {
  readonly id: string;
  readonly actor: string;
  readonly clientType: string;
}

export interface ShapeWorld {
  readonly db: FreshDatabase;
  readonly alpha: ShapeBusiness;
  readonly bravo: ShapeBusiness;
}

/** A business with one person, its actor and one client, whose trigger installs the client type. */
async function business(db: FreshDatabase, key: string, client: string): Promise<ShapeBusiness> {
  const id = await insertBusiness(db.app, key);
  return await db.app.withBusiness(id, async (tx) => {
    const actor = await insertActor(tx, await insertPerson(tx, `${key} owner`));
    await tx.query(
      `insert into public.clients (business_id, id, name, created_by_actor_id)
       values ($1, $2, $3, $4)`,
      [id, randomUUID(), client, actor],
    );
    const [type] = await tx.query<{ id: string }>(
      `select id from public.record_types where business_id = $1 and key = 'client'`,
      [id],
    );
    return { id, actor, clientType: type?.id ?? '' };
  });
}

export async function shapeWorld(part: string): Promise<ShapeWorld> {
  const db = await createFreshDatabase({ part });
  return {
    db,
    alpha: await business(db, `${part}-alpha`, 'Saltbush Joinery'),
    bravo: await business(db, `${part}-bravo`, 'Harbour Lane Bakery'),
  };
}

/** A choice field a person added to a client type, answering its id. */
export async function choiceField(tx: TenantQuery, typeId: string, key: string): Promise<string> {
  const id = randomUUID();
  await tx.query(
    `insert into public.field_defs
       (business_id, id, record_type_id, key, label, value_type, write_mode, origin, kind)
     values ($1, $2, $3, $4, $4, 'text', 'generic', 'business', 'choice')`,
    [tx.businessId, id, typeId, key],
  );
  return id;
}

/** One option of a choice field, labelled with its key. */
export async function option(
  tx: TenantQuery,
  field: string,
  key: string,
  at: number,
): Promise<void> {
  await tx.query(
    `insert into public.field_choices (business_id, field_def_id, key, label, position)
     values ($1, $2, $3, $3, $4)`,
    [tx.businessId, field, key, at],
  );
}

class Rollback extends Error {}

/** Break the model, ask the conformance set, and roll back whatever the answer was. */
export async function whenTheModelIs(
  db: FreshDatabase,
  breakage: string,
): Promise<readonly string[]> {
  let seen: readonly Finding[] = [];
  try {
    await db.admin.transaction(async (execute) => {
      await execute(breakage);
      seen = await domainModelConformance(execute);
      throw new Rollback();
    });
  } catch (error) {
    if (!(error instanceof Rollback)) throw error;
  }
  return seen.map((finding) => `${finding.rule} @ ${finding.object}`);
}

export interface FieldShape {
  readonly key: string;
  readonly valueType: string;
  readonly kind: string | null;
  readonly position: number | null;
  readonly tracked: boolean;
  readonly origin: string;
}

/** What `CLIENT_FIELDS` held in code, as the definitions now carry it. */
export const PRESET_SHAPE: readonly FieldShape[] = CLIENT_FIELDS.map((field, at) => ({
  key: field.key,
  valueType: field.valueType,
  kind: field.format,
  position: at + 1,
  tracked: field.history === true,
  origin: 'preset',
}));

/** The client type's fields as its business reads them, in layout order. */
export async function clientShape(
  db: FreshDatabase,
  of: ShapeBusiness,
): Promise<readonly FieldShape[]> {
  const fields = await db.app.withBusiness(
    of.id,
    async (tx) => await readFieldDefinitions(tx, of.clientType),
  );
  return fields
    .map(({ key, valueType, kind, position, tracked, origin }) => ({
      key,
      valueType,
      kind,
      position,
      tracked,
      origin,
    }))
    .toSorted((a, b) => (a.position ?? 0) - (b.position ?? 0));
}
