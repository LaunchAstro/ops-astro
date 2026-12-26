// SPDX-License-Identifier: AGPL-3.0-only
//
// A migration that adds a kind to `ops.api_events` writes the whole list again,
// so it could drop one that another branch added in the meantime and that
// signal's alert would never be raised. Every kind the detector knows, and those
// two migrations name ahead of it, are still taken from the application, and a
// kind nobody named is not (#4004, 20261226030000; #1452, 20261223070000).

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RULES } from '../../apps/api/alerts/detect.ts';
import {
  createFreshDatabase,
  databaseUrlFromEnvironment,
  type FreshDatabase,
} from '../support/fresh-database.ts';

const KINDS = [...new Set([...Object.keys(RULES), 'password-refused', 'stored-file-changed'])];

describe.skipIf(databaseUrlFromEnvironment() === undefined)("the outbox's kinds", () => {
  let db: FreshDatabase;
  beforeAll(async () => {
    db = await createFreshDatabase({ part: 'aek' });
  });
  afterAll(async () => {
    await db?.drop();
  });

  const append = async (kind: string, event: string | null = null): Promise<unknown> =>
    await db.app.withBusiness('00000000-0000-0000-0000-000000000000', (tx) =>
      tx.query('insert into ops.api_events (kind, event) values ($1, $2::text::jsonb)', [
        kind,
        event,
      ]),
    );

  it.each(KINDS)('takes %s from the application', async (kind) => {
    await append(kind);
    const rows = await db.admin.execute<{ readonly n: number }>(
      'select count(*)::int as n from ops.api_events where kind = $1',
      [kind],
    );
    expect(rows[0]?.n).toBe(1);
  });

  it('takes an error with its event, and no kind that nobody named', async () => {
    await append('error', '{}');
    await expect(append('a-kind-nobody-named')).rejects.toMatchObject({
      code: '23514',
      message: expect.stringContaining('api_events_kind_check'),
    });
  });
});
