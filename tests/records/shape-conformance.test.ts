// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite conformance: Record shape conformance: the domain model conformance set is green with two businesses' client types and a choice field holding options, and flags a kind that disagrees with its value type, an option on a field that is not a choice, a ninth tracked field and a business field that is not plain.
//
// The domain model's conformance set reads a record type's shape. Green with
// two businesses' client types and a choice field holding options; then each
// rule is broken by hand inside an administrative transaction that is rolled
// back, and the set must name the field or constraint that broke it. Where
// the schema holds the rule, the breakage drops the constraint first, and the
// set must see that too.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { domainModelConformance } from '../../packages/core-records/src/records/conformance.ts';
import { describeFindings } from '../../packages/core-records/src/tenancy/conformance.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { choiceField, option, shapeWorld, whenTheModelIs, type ShapeWorld } from './shape-world.ts';

let w: ShapeWorld;

async function greenWithOptions(): Promise<void> {
  await w.db.app.withBusiness(w.alpha.id, async (tx) => {
    const field = await choiceField(tx, w.alpha.clientType, 'referral_kind');
    await option(tx, field, 'partner', 1);
    await option(tx, field, 'past_client', 2);
  });
  expect(describeFindings(await domainModelConformance(w.db.admin.execute))).toBe('');
}

async function kindDisagrees(): Promise<void> {
  const found = await whenTheModelIs(
    w.db,
    `alter table public.field_defs drop constraint field_defs_kind_matches_value_type;
     update public.field_defs set kind = 'date'
      where business_id = '${w.alpha.id}' and key = 'trading_name'`,
  );
  expect(found).toContain(
    "a field's kind is a way of drawing its value type @ client.trading_name",
  );
  expect(found).toContain(
    'the field definition refuses a kind its value type cannot hold @ field_defs.field_defs_kind_matches_value_type',
  );
}

async function optionOnText(): Promise<void> {
  const found = await whenTheModelIs(
    w.db,
    `alter table public.field_choices drop constraint field_choices_field_fkey;
     insert into public.field_choices (business_id, field_def_id, key, label, position)
     select business_id, id, 'stray', 'Stray', 1 from public.field_defs
      where business_id = '${w.alpha.id}' and key = 'trading_name'`,
  );
  expect(found).toContain(
    'a choice option belongs to a choice field of its own business @ client.trading_name.stray',
  );
  expect(found).toContain(
    'an option names its field and that field is a choice @ field_choices.field_choices_field_fkey',
  );
}

async function ninthTracked(): Promise<void> {
  // Billing email, owner and lifecycle are tracked; six more make nine.
  const found = await whenTheModelIs(
    w.db,
    `update public.field_defs set tracked = true
      where business_id = '${w.alpha.id}' and record_type_id = '${w.alpha.clientType}'
        and key in ('trading_name', 'legal_name', 'abn', 'industry', 'address', 'website')`,
  );
  expect(found).toContain('a record type shows the history of eight live fields at most @ client');
}

async function businessFieldShared(): Promise<void> {
  const found = await whenTheModelIs(
    w.db,
    `alter table public.field_defs drop constraint field_defs_business_field_is_plain;
     insert into public.field_defs
       (business_id, id, record_type_id, key, label, value_type, write_mode, origin,
        visibility_class)
     values ('${w.alpha.id}', gen_random_uuid(), '${w.alpha.clientType}', 'portal_note',
             'Portal note', 'text', 'generic', 'business', 'shared')`,
  );
  expect(found).toContain(
    'a field a business added is generic, internal, unsearchable and not unique @ client.portal_note',
  );
  expect(found).toContain(
    'the field definition refuses a business field that is not plain @ field_defs.field_defs_business_field_is_plain',
  );
}

async function historyColumnGrant(): Promise<void> {
  const found = await whenTheModelIs(
    w.db,
    `grant update (actions) on public.shape_changes to ops_astro_app`,
  );
  expect(found).toContain('the shape history is append only @ shape_changes');
}

async function historyKeysDropped(): Promise<void> {
  const found = await whenTheModelIs(
    w.db,
    `alter table public.shape_changes drop constraint shape_changes_record_type_fkey;
     alter table public.shape_changes drop constraint shape_changes_actor_fkey`,
  );
  expect(found).toContain(
    'a shape row names only rows of its own business @ shape_changes.shape_changes_record_type_fkey',
  );
  expect(found).toContain(
    'a shape row names only rows of its own business @ shape_changes.shape_changes_actor_fkey',
  );
}

describe.skipIf(databaseUrlFromEnvironment() === undefined)('the shape conformance set', () => {
  beforeAll(async () => {
    w = await shapeWorld('shapeset');
  }, 120_000);

  afterAll(async () => {
    await w?.db.drop();
  });

  it(
    'the domain model conformance set is green with two client types and a choice field holding options',
    greenWithOptions,
  );
  it(
    'the domain model conformance set flags a kind that disagrees with its value type',
    kindDisagrees,
  );
  it(
    'the domain model conformance set flags a choice option on a field that is not a choice',
    optionOnText,
  );
  it(
    'the domain model conformance set flags a ninth tracked field on one record type',
    ninthTracked,
  );
  it(
    'the domain model conformance set flags a business field that is not generic and internal',
    businessFieldShared,
  );
  it(
    'the domain model conformance set flags an update granted on one column of the shape history',
    historyColumnGrant,
  );
  it(
    "the domain model conformance set flags a shape history key that no longer names its own business's rows",
    historyKeysDropped,
  );
});
