// SPDX-License-Identifier: AGPL-3.0-only
//
// Where a record type's shape is stored: each field's kind, place and tracked
// mark on its definition, a choice field's options as rows, and the history of
// shape changes, append only. Two made-up businesses each install the
// `agency` preset's client type by making a client. The conformance cases
// break one rule inside an administrative transaction that is rolled back,
// and ask the domain model's conformance set whether it saw it.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CLIENT_FIELDS } from '../../packages/core-records/src/clients/client-fields.ts';
import { domainModelConformance } from '../../packages/core-records/src/records/conformance.ts';
import {
  readFieldChoices,
  readFieldDefinitions,
} from '../../packages/core-records/src/records/field-store.ts';
import {
  describeFindings,
  type Finding,
} from '../../packages/core-records/src/tenancy/conformance.ts';
import type { TenantQuery } from '../../packages/core-records/src/tenancy/database.ts';
import {
  createFreshDatabase,
  databaseUrlFromEnvironment,
  type FreshDatabase,
} from '../support/fresh-database.ts';
import { insertActor, insertBusiness, insertPerson } from '../identity/fixture.ts';

const serverUrl = databaseUrlFromEnvironment();

class Rollback extends Error {}

interface Business {
  readonly id: string;
  readonly actor: string;
  readonly clientType: string;
}

let db: FreshDatabase;
let alpha: Business;
let bravo: Business;

/** A business with one person, its actor and one client, whose trigger installs the client type. */
async function business(key: string, client: string): Promise<Business> {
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

/** A choice field a person added to the business's client type, answering its id. */
async function choiceField(tx: TenantQuery, typeId: string, key: string): Promise<string> {
  const id = randomUUID();
  await tx.query(
    `insert into public.field_defs
       (business_id, id, record_type_id, key, label, value_type, write_mode, origin, kind)
     values ($1, $2, $3, $4, $4, 'text', 'generic', 'business', 'choice')`,
    [tx.businessId, id, typeId, key],
  );
  return id;
}

async function option(tx: TenantQuery, field: string, key: string, at: number): Promise<void> {
  await tx.query(
    `insert into public.field_choices (business_id, field_def_id, key, label, position)
     values ($1, $2, $3, $3, $4)`,
    [tx.businessId, field, key, at],
  );
}

/** Break the model, ask the conformance set, and roll back whatever the answer was. */
async function whenTheModelIs(breakage: string): Promise<readonly Finding[]> {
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
  return seen;
}

const found = (findings: readonly Finding[]): readonly string[] =>
  findings.map((finding) => `${finding.rule} @ ${finding.object}`);

/** What `CLIENT_FIELDS` held in code, as the definitions now carry it. */
const PRESET_SHAPE = CLIENT_FIELDS.map((field, at) => ({
  key: field.key,
  valueType: field.valueType,
  kind: field.format,
  position: at + 1,
  tracked: field.history === true,
  origin: 'preset',
}));

async function clientShape(of: Business): Promise<unknown[]> {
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

describe.skipIf(serverUrl === undefined)('record shape storage', () => {
  beforeAll(async () => {
    db = await createFreshDatabase({ part: 'shape' });
    alpha = await business('shape-alpha', 'Saltbush Joinery');
    bravo = await business('shape-bravo', 'Harbour Lane Bakery');
  }, 120_000);

  afterAll(async () => {
    await db?.drop();
  });

  it("a new business's client type installs with every field's kind, position and tracked mark", async () => {
    expect(await clientShape(alpha)).toStrictEqual(PRESET_SHAPE);
    expect(await clientShape(bravo)).toStrictEqual(PRESET_SHAPE);
  });

  conformanceCases();
  storageCases();
});

function conformanceCases(): void {
  it('the domain model conformance set is green with two client types and a choice field holding options', async () => {
    await db.app.withBusiness(alpha.id, async (tx) => {
      const field = await choiceField(tx, alpha.clientType, 'referral_kind');
      await option(tx, field, 'partner', 1);
      await option(tx, field, 'past_client', 2);
    });
    const findings = await domainModelConformance(db.admin.execute);
    expect(describeFindings(findings)).toBe('');
  });

  it('the domain model conformance set flags a kind that disagrees with its value type', async () => {
    const findings = await whenTheModelIs(
      `alter table public.field_defs drop constraint field_defs_kind_matches_value_type;
       update public.field_defs set kind = 'date'
        where business_id = '${alpha.id}' and key = 'trading_name'`,
    );
    expect(found(findings)).toContain(
      "a field's kind is a way of drawing its value type @ client.trading_name",
    );
    expect(found(findings)).toContain(
      'the field definition refuses a kind its value type cannot hold @ field_defs.field_defs_kind_matches_value_type',
    );
  });

  it('the domain model conformance set flags a choice option on a field that is not a choice', async () => {
    const findings = await whenTheModelIs(
      `alter table public.field_choices drop constraint field_choices_field_fkey;
       insert into public.field_choices (business_id, field_def_id, key, label, position)
       select business_id, id, 'stray', 'Stray', 1 from public.field_defs
        where business_id = '${alpha.id}' and key = 'trading_name'`,
    );
    expect(found(findings)).toContain(
      'a choice option belongs to a choice field of its own business @ client.trading_name.stray',
    );
    expect(found(findings)).toContain(
      'an option names its field and that field is a choice @ field_choices.field_choices_field_fkey',
    );
  });

  it('the domain model conformance set flags a ninth tracked field on one record type', async () => {
    // Billing email, owner and lifecycle are tracked; six more make nine.
    const findings = await whenTheModelIs(
      `update public.field_defs set tracked = true
        where business_id = '${alpha.id}' and record_type_id = '${alpha.clientType}'
          and key in ('trading_name', 'legal_name', 'abn', 'industry', 'address', 'website')`,
    );
    expect(found(findings)).toContain(
      'a record type shows the history of eight live fields at most @ client',
    );
    expect(found(await domainModelConformance(db.admin.execute))).toStrictEqual([]);
  });

  it('the domain model conformance set flags a business field that is not generic and internal', async () => {
    const findings = await whenTheModelIs(
      `alter table public.field_defs drop constraint field_defs_business_field_is_plain;
       insert into public.field_defs
         (business_id, id, record_type_id, key, label, value_type, write_mode, origin,
          visibility_class)
       values ('${alpha.id}', gen_random_uuid(), '${alpha.clientType}', 'portal_note',
               'Portal note', 'text', 'generic', 'business', 'shared')`,
    );
    expect(found(findings)).toContain(
      'a field a business added is generic, internal, unsearchable and not unique @ client.portal_note',
    );
    expect(found(findings)).toContain(
      'the field definition refuses a business field that is not plain @ field_defs.field_defs_business_field_is_plain',
    );
  });
}

function storageCases(): void {
  it('shape changes are append only: the application role cannot update or delete a row', async () => {
    const row = randomUUID();
    await db.app.withBusiness(alpha.id, async (tx) => {
      await tx.query(
        `insert into public.shape_changes
           (business_id, id, record_type_id, shape_revision, actor_id, operation_id, actions)
         values ($1, $2, $3, 2, $4, 'shape-storage-op', '[{"kind":"add_field"}]'::jsonb)`,
        [alpha.id, row, alpha.clientType, alpha.actor],
      );
    });
    const asApp = async (statement: string): Promise<unknown> =>
      await db.app.withBusiness(alpha.id, async (tx) => await tx.query(statement, [row]));
    await expect(
      asApp(`update public.shape_changes set operation_id = 'rewritten' where id = $1`),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(asApp(`delete from public.shape_changes where id = $1`)).rejects.toMatchObject({
      code: '42501',
    });
    const [kept] = await db.admin.execute<{ operation_id: string }>(
      `select operation_id from public.shape_changes where id = $1`,
      [row],
    );
    expect(kept?.operation_id).toBe('shape-storage-op');
  });

  it("a choice option cannot point at another business's field", async () => {
    const bravoField = await db.app.withBusiness(
      bravo.id,
      async (tx) => await choiceField(tx, bravo.clientType, 'bravo_band'),
    );
    // Above row security, so the composite key alone is what refuses it.
    await expect(
      db.admin.execute(
        `insert into public.field_choices (business_id, field_def_id, key, label, position)
         values ($1, $2, 'crossed', 'Crossed', 1)`,
        [alpha.id, bravoField],
      ),
    ).rejects.toMatchObject({ code: '23503', constraint_name: 'field_choices_field_fkey' });
    // In alpha's session, naming bravo's field, and naming bravo as the business.
    await expect(
      db.app.withBusiness(alpha.id, async (tx) => await option(tx, bravoField, 'crossed', 1)),
    ).rejects.toMatchObject({ code: '23503' });
    await expect(
      db.app.withBusiness(alpha.id, async (tx) => {
        await tx.query(
          `insert into public.field_choices (business_id, field_def_id, key, label, position)
           values ($1, $2, 'crossed', 'Crossed', 1)`,
          [bravo.id, bravoField],
        );
      }),
    ).rejects.toMatchObject({ code: '42501' });
    const written = await db.admin.execute(
      `select 1 from public.field_choices where key = 'crossed'`,
    );
    expect(written).toStrictEqual([]);
  });

  it('a choice field reads back its options in order, a retired one marked, and only in its own business', async () => {
    const field = await db.app.withBusiness(alpha.id, async (tx) => {
      const id = await choiceField(tx, alpha.clientType, 'service_band');
      await option(tx, id, 'second', 2);
      await option(tx, id, 'first', 1);
      await tx.query(
        `update public.field_choices set retired_at = now(), retired_by_actor_id = $2
          where field_def_id = $1 and key = 'second'`,
        [id, alpha.actor],
      );
      return id;
    });
    const read = await db.app.withBusiness(
      alpha.id,
      async (tx) => await readFieldChoices(tx, alpha.clientType),
    );
    const mine = read.filter((choice) => choice.fieldDefId === field);
    expect(mine.map(({ key, label, position }) => ({ key, label, position }))).toStrictEqual([
      { key: 'first', label: 'first', position: 1 },
      { key: 'second', label: 'second', position: 2 },
    ]);
    expect(mine.map((choice) => choice.retiredAt !== null)).toStrictEqual([false, true]);
    // Bravo, asking for alpha's type, sees nothing of it.
    const crossed = await db.app.withBusiness(
      bravo.id,
      async (tx) => await readFieldChoices(tx, alpha.clientType),
    );
    expect(crossed).toStrictEqual([]);
  });
}
