// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: Record shape storage: a new business's client type installs each field's kind, place and tracked mark; shape changes are append only; a choice option never points at another business's field, keeps its key, and reads back in order only in its own business.
//
// Where a record type's shape is stored: each field's kind, place and tracked
// mark on its definition, a choice field's options as rows that keep their
// key and stay in their own business, and the history of shape changes,
// append only. Two made-up businesses each install the `agency` preset's
// client type by making a client.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFieldChoices } from '../../packages/core-records/src/records/field-store.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { insertActor, insertPerson } from '../identity/fixture.ts';
import {
  choiceField,
  clientShape,
  option,
  PRESET_SHAPE,
  shapeWorld,
  type ShapeWorld,
} from './shape-world.ts';

let w: ShapeWorld;

async function newBusinessInstalls(): Promise<void> {
  expect(await clientShape(w.db, w.alpha)).toStrictEqual(PRESET_SHAPE);
  expect(await clientShape(w.db, w.bravo)).toStrictEqual(PRESET_SHAPE);
}

async function historyAppendOnly(): Promise<void> {
  const row = randomUUID();
  await w.db.app.withBusiness(w.alpha.id, async (tx) => {
    await tx.query(
      `insert into public.shape_changes
         (business_id, id, record_type_id, shape_revision, actor_id, operation_id, actions)
       values ($1, $2, $3, 2, $4, 'shape-storage-op', '[{"kind":"add_field"}]'::jsonb)`,
      [w.alpha.id, row, w.alpha.clientType, w.alpha.actor],
    );
  });
  const asApp = async (statement: string): Promise<unknown> =>
    await w.db.app.withBusiness(w.alpha.id, async (tx) => await tx.query(statement, [row]));
  await expect(
    asApp(`update public.shape_changes set operation_id = 'rewritten' where id = $1`),
  ).rejects.toMatchObject({ code: '42501' });
  await expect(asApp(`delete from public.shape_changes where id = $1`)).rejects.toMatchObject({
    code: '42501',
  });
  const kept = await w.db.admin.execute<{ operation_id: string }>(
    `select operation_id from public.shape_changes where id = $1`,
    [row],
  );
  expect(kept.map((each) => each.operation_id)).toStrictEqual(['shape-storage-op']);
}

const crossInsert = `insert into public.field_choices (business_id, field_def_id, key, label, position)
  values ($1, $2, 'crossed', 'Crossed', 1)`;

async function optionStaysInItsBusiness(): Promise<void> {
  const bravoField = await w.db.app.withBusiness(
    w.bravo.id,
    async (tx) => await choiceField(tx, w.bravo.clientType, 'bravo_band'),
  );
  // Above row security, so the composite key alone is what refuses it.
  await expect(w.db.admin.execute(crossInsert, [w.alpha.id, bravoField])).rejects.toMatchObject({
    code: '23503',
    constraint_name: 'field_choices_field_fkey',
  });
  // In alpha's session, naming bravo's field under alpha, then under bravo.
  await expect(
    w.db.app.withBusiness(w.alpha.id, async (tx) => await option(tx, bravoField, 'crossed', 1)),
  ).rejects.toMatchObject({ code: '23503' });
  await expect(
    w.db.app.withBusiness(w.alpha.id, async (tx) => {
      await tx.query(crossInsert, [w.bravo.id, bravoField]);
    }),
  ).rejects.toMatchObject({ code: '42501' });
  const written = await w.db.admin.execute(
    `select 1 from public.field_choices where key = 'crossed'`,
  );
  expect(written).toHaveLength(0);
}

async function optionKeyFixed(): Promise<void> {
  await w.db.app.withBusiness(w.alpha.id, async (tx) => {
    const field = await choiceField(tx, w.alpha.clientType, 'renewal_band');
    await option(tx, field, 'annual', 1);
  });
  const change = async (set: string): Promise<void> => {
    await w.db.app.withBusiness(w.alpha.id, async (tx) => {
      await tx.query(`update public.field_choices set ${set} where key = 'annual'`);
    });
  };
  await expect(change(`key = 'yearly'`)).rejects.toMatchObject({ code: '23001' });
  await expect(change(`field_def_id = gen_random_uuid()`)).rejects.toMatchObject({
    code: '23001',
  });
}

async function choicesReadBack(): Promise<void> {
  const field = await w.db.app.withBusiness(w.alpha.id, async (tx) => {
    const id = await choiceField(tx, w.alpha.clientType, 'service_band');
    await option(tx, id, 'second', 2);
    await option(tx, id, 'first', 1);
    await tx.query(
      `update public.field_choices set retired_at = now(), retired_by_actor_id = $2
        where field_def_id = $1 and key = 'second'`,
      [id, w.alpha.actor],
    );
    return id;
  });
  const read = await w.db.app.withBusiness(
    w.alpha.id,
    async (tx) => await readFieldChoices(tx, w.alpha.clientType),
  );
  const mine = read.filter((choice) => choice.fieldDefId === field);
  expect(mine.map(({ key, label, position }) => ({ key, label, position }))).toStrictEqual([
    { key: 'first', label: 'first', position: 1 },
    { key: 'second', label: 'second', position: 2 },
  ]);
  expect(mine.map((choice) => choice.retiredAt !== null)).toStrictEqual([false, true]);
  // Bravo, asking for alpha's type, sees nothing of it.
  const crossed = await w.db.app.withBusiness(
    w.bravo.id,
    async (tx) => await readFieldChoices(tx, w.alpha.clientType),
  );
  expect(crossed).toHaveLength(0);
}

/** An update in alpha's session, answering the error code or 'ok'. */
async function inAlpha(statement: string, parameters: readonly unknown[] = []): Promise<string> {
  try {
    await w.db.app.withBusiness(w.alpha.id, async (tx) => {
      await tx.query(statement, [...parameters]);
    });
    return 'ok';
  } catch (error) {
    return (error as { code?: string }).code ?? 'thrown';
  }
}

async function retirementFinal(): Promise<void> {
  const other = await w.db.app.withBusiness(
    w.alpha.id,
    async (tx) => await insertActor(tx, await insertPerson(tx, 'alpha second owner')),
  );
  await w.db.app.withBusiness(w.alpha.id, async (tx) => {
    const field = await choiceField(tx, w.alpha.clientType, 'retire_band');
    await option(tx, field, 'gone', 1);
    await tx.query(
      `update public.field_choices set retired_at = now(), retired_by_actor_id = $1
        where key = 'gone'`,
      [w.alpha.actor],
    );
  });
  const where = `where key = 'gone'`;
  expect({
    undone: await inAlpha(
      `update public.field_choices set retired_at = null, retired_by_actor_id = null ${where}`,
    ),
    renamed: await inAlpha(`update public.field_choices set retired_by_actor_id = $1 ${where}`, [
      other,
    ]),
    redated: await inAlpha(`update public.field_choices set retired_at = now() ${where}`),
    relabelled: await inAlpha(`update public.field_choices set label = 'Gone, renamed' ${where}`),
  }).toStrictEqual({ undone: '23001', renamed: '23001', redated: '23001', relabelled: 'ok' });
  const [kept] = await w.db.admin.execute<{ by: string }>(
    `select retired_by_actor_id as by from public.field_choices ${where}`,
  );
  expect(kept?.by).toBe(w.alpha.actor);
}

async function originFixed(): Promise<void> {
  await w.db.app.withBusiness(
    w.alpha.id,
    async (tx) => await choiceField(tx, w.alpha.clientType, 'origin_band'),
  );
  expect(
    await inAlpha(`update public.field_defs set origin = 'preset' where key = 'origin_band'`),
  ).toBe('23001');
}

async function revisionSteps(): Promise<void> {
  const set = async (to: number): Promise<string> =>
    await inAlpha(`update public.record_types set shape_revision = $1 where id = $2`, [
      to,
      w.alpha.clientType,
    ]);
  expect({
    jump: await set(3),
    step: await set(2),
    back: await set(1),
    same: await inAlpha(`update public.record_types set name = name where id = $1`, [
      w.alpha.clientType,
    ]),
  }).toStrictEqual({ jump: '23001', step: 'ok', back: '23001', same: 'ok' });
}

describe.skipIf(databaseUrlFromEnvironment() === undefined)('record shape storage', () => {
  beforeAll(async () => {
    w = await shapeWorld('shapestore');
  }, 120_000);

  afterAll(async () => {
    await w?.db.drop();
  });

  it(
    "a new business's client type installs with every field's kind, position and tracked mark",
    newBusinessInstalls,
  );
  it(
    'shape changes are append only: the application role cannot update or delete a row',
    historyAppendOnly,
  );
  it("a choice option cannot point at another business's field", optionStaysInItsBusiness);
  it(
    "an option's key and field never change once written, so a stored key keeps naming it",
    optionKeyFixed,
  );
  it(
    'a choice field reads back its options in order, a retired one marked, and only in its own business',
    choicesReadBack,
  );
  it(
    'a retired option stays retired, naming who retired it, and only its label may change',
    retirementFinal,
  );
  it(
    "a field's origin never changes, so a business field stays plain and a preset upgrade never takes it",
    originFixed,
  );
  it("a record type's shape revision only ever rises, one at a time", revisionSteps);
});
