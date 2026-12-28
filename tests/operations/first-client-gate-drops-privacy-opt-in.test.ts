// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: The first-client gate no longer asks for the OAIC opt-in: from empty the readiness function and the table drop it, and a database that recorded it keeps the row whole in ops.gate_items_retired, out of the application's reach, with every other item's row unchanged
//
// #2713: the first-client gate no longer asks for Agency Astro's entry on the
// OAIC's Privacy Opt-In Register (`privacy-opt-in`). The owner is under the
// small-business threshold and not required to opt in (8 December 2026). The
// command refuses the item as one it does not know, the readiness function
// stops listing it, and the table refuses a row for it. A row an installation
// already recorded moves to `ops.gate_items_retired` with its link, owner's
// line and time, and every other item's row stays as it was.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GATE_ITEMS } from '../../packages/core-commands/src/index.ts';
import { recordGateItem } from '../../packages/core-commands/src/commands/gate-write.ts';
import {
  applyMigrations,
  readMigrations,
} from '../../packages/core-records/src/tenancy/migrate.ts';
import {
  createEmptyDatabase,
  databaseUrlFromEnvironment,
  type EmptyDatabase,
} from '../support/fresh-database.ts';

const DROP = '20261208190000_gate_drops_privacy_opt_in';

/** Every item the gate still asks for, in the order `GATE_ITEMS` gives them. */
const KEPT = [
  'tested-backups',
  'second-factor',
  'legal-basics',
  'privacy-act-statement',
  'overseas-register',
  'breach-runbook',
  'security-pass',
  'phone-alerts',
  'cloudflare-rolled',
  'training-line',
  'privacy-procedure',
] as const;

/** The record that closed the line before #2713: the register entry with the owner's line. */
const OPT_IN = {
  item: 'privacy-opt-in',
  evidence:
    'https://www.oaic.gov.au/privacy/privacy-registers/privacy-opt-in-register?keys=Agency+Astro',
  statement: 'The published privacy policy matches the register entry.',
} as const;

const PHONE = {
  item: 'phone-alerts',
  evidence: 'https://evidence.example/phone-alerts/1',
} as const;

/** A transaction the refusal must never reach. */
const UNTOUCHED = {
  query: () => {
    throw new Error('the refusal read the database');
  },
};

describe('the first-client gate drops the privacy opt-in (no database)', () => {
  it('lists every other item and line as before, and no privacy-opt-in', () => {
    expect([...GATE_ITEMS]).toStrictEqual([...KEPT]);
  });

  it('refuses the register entry, with its owner line, as an item it does not know, before reading anything', async () => {
    const answer = await recordGateItem(
      UNTOUCHED as never,
      {} as never,
      {
        command: 'operations.record_gate_item',
        operationId: 'op',
        ...OPT_IN,
      } as never,
    );
    expect(answer).toMatchObject({ refusal: { code: 'FIELD_VALUE_INVALID', names: ['item'] } });
    expect(JSON.stringify(answer)).not.toMatch(/opt-in|OAIC/iu);
  });

  it("names no opt-in in the evidence refusal's fixes", async () => {
    const answer = await recordGateItem(
      UNTOUCHED as never,
      {} as never,
      {
        command: 'operations.record_gate_item',
        operationId: 'op',
        item: 'phone-alerts',
        evidence: 'http://evidence.example/a',
      } as never,
    );
    expect(answer).toMatchObject({ refusal: { code: 'FIELD_VALUE_INVALID', names: ['evidence'] } });
    expect(JSON.stringify(answer)).not.toMatch(/opt-in|OAIC/iu);
  });
});

const configured = databaseUrlFromEnvironment() !== undefined;

if (!configured) {
  console.warn(
    'operations/first-client-gate-drops-privacy-opt-in: DATABASE_URL is unset, so the database cases did not run.',
  );
}

interface Row {
  readonly item: string;
  readonly evidence: string;
  readonly statement: string | null;
  readonly recorded_at: Date;
}

/** A gate table's rows in item order, as plain objects. */
const rows = async (db: EmptyDatabase, table: string): Promise<readonly Row[]> =>
  (
    await db.admin.execute<Row & Record<string, unknown>>(
      `select item, evidence, statement, recorded_at from ${table} order by item`,
    )
  ).map(({ item, evidence, statement, recorded_at }) => ({
    item,
    evidence,
    statement,
    recorded_at,
  }));

const openItems = async (db: EmptyDatabase): Promise<readonly string[]> => {
  const [row] = await db.admin.execute<{ open_items: string[] }>(
    'select open_items from public.first_client_readiness()',
  );
  return row!.open_items;
};

/** How the table answers a row for the opt-in, written past the command. */
const insertOptIn = async (db: EmptyDatabase): Promise<string> =>
  await db.admin
    .execute('insert into ops.gate_items (item, evidence, statement) values ($1, $2, $3)', [
      OPT_IN.item,
      OPT_IN.evidence,
      OPT_IN.statement,
    ])
    .then(
      () => 'stored',
      (error: unknown) =>
        /gate_items_item_known/u.test(String(error)) ? 'refused as unknown' : String(error),
    );

/**
 * An installation that recorded the opt-in and one other item before the
 * drop, then took every migration: the database and its rows as recorded.
 */
async function upgradedWithOptIn(
  migrations: ReturnType<typeof readMigrations>,
): Promise<{ db: EmptyDatabase; recorded: readonly Row[] }> {
  const db = await createEmptyDatabase({ part: 'gate_2713_upgrade' });
  const at = migrations.findIndex((m) => m.version === DROP);
  await applyMigrations(db.admin, at < 0 ? migrations : migrations.slice(0, at));
  for (const row of [OPT_IN, { ...PHONE, statement: null }]) {
    // oxlint-disable-next-line no-await-in-loop
    await db.admin.execute(
      'insert into ops.gate_items (item, evidence, statement) values ($1, $2, $3)',
      [row.item, row.evidence, row.statement],
    );
  }
  const recorded = await rows(db, 'ops.gate_items');
  await db.closeSessions();
  await applyMigrations(db.admin, migrations);
  return { db, recorded };
}

/** How the application's role is answered on the retired table: read, write, delete. */
async function appAnswers(db: EmptyDatabase): Promise<string[]> {
  return await Promise.all(
    [
      'select item from ops.gate_items_retired',
      `insert into ops.gate_items_retired (item, evidence, recorded_at) values ('x', 'https://e.example/x', now())`,
      'delete from ops.gate_items_retired',
    ].map(
      async (sql) =>
        await db.app
          .withBusiness(randomUUID(), async (tx) => await tx.query(sql))
          .then(
            () => 'allowed',
            (error: unknown) =>
              /permission denied/u.test(String(error)) ? 'denied' : String(error),
          ),
    ),
  );
}

describe.skipIf(!configured)('the first-client gate drops the privacy opt-in (database)', () => {
  let empty: EmptyDatabase;
  let upgraded: EmptyDatabase;
  let recorded: readonly Row[];

  beforeAll(async () => {
    const migrations = readMigrations('migrations');
    empty = await createEmptyDatabase({ part: 'gate_2713_empty' });
    await applyMigrations(empty.admin, migrations);
    ({ db: upgraded, recorded } = await upgradedWithOptIn(migrations));
  }, 300_000);

  afterAll(async () => {
    await empty?.drop();
    await upgraded?.drop();
  });

  it('from empty: the readiness function lists every kept item and no privacy-opt-in, and the table refuses a row for it', async () => {
    expect(await openItems(empty)).toStrictEqual([...KEPT].toSorted());
    expect(await insertOptIn(empty)).toBe('refused as unknown');
    expect(await rows(empty, 'ops.gate_items')).toStrictEqual([]);
    expect(await rows(empty, 'ops.gate_items_retired')).toStrictEqual([]);
  });

  it('with a recorded opt-in: the row moves to the retired table whole, the other item stays, and the gate opens without it', async () => {
    // Read in item order before the drop: phone-alerts, then privacy-opt-in.
    const [phone, optIn] = recorded;
    expect([phone?.item, optIn?.item]).toStrictEqual(['phone-alerts', 'privacy-opt-in']);
    expect(await rows(upgraded, 'ops.gate_items')).toStrictEqual([phone]);
    expect(await rows(upgraded, 'ops.gate_items_retired')).toStrictEqual([optIn]);
    expect(await openItems(upgraded)).toStrictEqual(
      KEPT.filter((item) => item !== 'phone-alerts').toSorted(),
    );
    expect(await insertOptIn(upgraded)).toBe('refused as unknown');
  });

  it("the application's role neither reads nor writes the retired table", async () => {
    const answers = await appAnswers(upgraded);
    expect(answers).toStrictEqual(['denied', 'denied', 'denied']);
  });
});
