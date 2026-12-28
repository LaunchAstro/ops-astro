// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: Tagged historical secret fingerprints are accepted only for secret.set, with append-only runtime privileges retained.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { insertActor, insertBusiness, insertPerson } from '../identity/fixture.ts';
import {
  createFreshDatabase,
  databaseUrlFromEnvironment,
  type FreshDatabase,
} from '../support/fresh-database.ts';

const test = it.skipIf(databaseUrlFromEnvironment() === undefined);

const tagged = `secret-digest-v1:${'a'.repeat(64)}`;

let db: FreshDatabase;
let business: string;
let actor: string;
const insert = (table: 'operations' | 'audit_events', command: string, digest: string) =>
  db.app.withBusiness(business, (tx) =>
    table === 'operations'
      ? tx.query(
          `insert into operations (business_id,id,actor_id,operation_id,command,payload_digest,outcome,result)
          values ($1,$2,$3,$4,$5,$6,'applied','{}')`,
          [business, randomUUID(), actor, randomUUID(), command, digest],
        )
      : tx.query(
          `insert into audit_events (business_id,id,actor_id,command,payload_digest,outcome,seq,hash)
          values ($1,$2,$3,$4,$5,'applied',1,$6)`,
          [business, randomUUID(), actor, command, digest, '0'.repeat(64)],
        ),
  );

beforeAll(async () => {
  if (databaseUrlFromEnvironment() === undefined) return;
  db = await createFreshDatabase({ part: 'secretdigestshape' });
  business = await insertBusiness(db.app, 'digest-shape');
  actor = await db.app.withBusiness(business, async (tx) =>
    insertActor(tx, await insertPerson(tx, 'Auditor')),
  );
});
afterAll(async () => {
  await db?.drop();
});

test.each(['operations'] as const)('allows a migrated secret fingerprint in %s', async (table) => {
  await expect(insert(table, 'secret.set', tagged)).resolves.toBeDefined();
});

test.each(['operations'] as const)(
  'refuses a migrated fingerprint for another command in %s',
  async (table) => {
    await expect(insert(table, 'task.create', tagged)).rejects.toThrow(/digest_shape/u);
  },
);

test.each(['operations'] as const)(
  'refuses unknown versions and malformed fingerprints in %s',
  async (table) => {
    await Promise.all(
      [tagged.replace('v1:', 'v2:'), `${tagged}a`, 'secret-digest-v1:', tagged.toUpperCase()].map(
        async (digest) => {
          await expect(insert(table, 'secret.set', digest)).rejects.toThrow(/digest_shape/u);
        },
      ),
    );
  },
);

test.each(['operations'] as const)(
  'still stores ordinary hashes and denies app updates in %s',
  async (table) => {
    await insert(table, 'secret.set', 'b'.repeat(64));
    await expect(
      db.app.withBusiness(business, (tx) =>
        tx.query(`update ${table} set payload_digest=$1`, ['c'.repeat(64)]),
      ),
    ).rejects.toThrow(/permission denied/u);
  },
);
