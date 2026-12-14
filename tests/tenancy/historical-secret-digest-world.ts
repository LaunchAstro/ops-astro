// SPDX-License-Identifier: AGPL-3.0-only
import { randomUUID } from 'node:crypto';
import { insertActor, insertBusiness, insertPerson } from '../identity/fixture.ts';
import { createFreshDatabase, type FreshDatabase } from '../support/fresh-database.ts';
import {
  credentialKeyring,
  type CredentialKeysDecision,
} from '../../packages/core-records/src/authority/credential-keys.ts';
import type { AdminConnection } from '../../packages/core-records/src/tenancy/database.ts';
import { payloadDigest } from '../../packages/core-digest/src/index.ts';
import {
  comparablePayload,
  requestDigest,
} from '../../packages/core-commands/src/commands/payload.ts';
import type { UncheckedRequest } from '../../packages/core-commands/src/commands/requests.ts';

export const CUTOFF = '2026-01-02T00:00:00.000Z';
export const keys: Extract<CredentialKeysDecision, { readonly ok: true }> = {
  ok: true,
  keys: credentialKeyring('proof', new Map([['proof', Buffer.alloc(32, 3)]])),
} as const;
export const request: UncheckedRequest = {
  command: 'secret.set',
  operationId: 'historical-migration-proof',
  name: 'proof.key',
  value: '4821',
};
export interface World {
  readonly db: FreshDatabase;
  readonly owner: AdminConnection;
  readonly first: { readonly businessId: string; readonly actorId: string };
  readonly other: { readonly businessId: string; readonly actorId: string };
  readonly plain: string;
  readonly keyed: string;
}

export function asRole(admin: AdminConnection, role: string): AdminConnection {
  if (!/^[a-z0-9_]+$/u.test(role)) throw new Error('unexpected fixture role');
  return {
    ...admin,
    transaction: (run, options) =>
      admin.transaction(async (execute) => {
        await execute(`set local role "${role}"`);
        return await run(execute);
      }, options),
  };
}

async function principal(db: FreshDatabase, key: string) {
  const businessId = await insertBusiness(db.app, key);
  const actorId = await db.app.withBusiness(businessId, async (tx) =>
    insertActor(tx, await insertPerson(tx, 'Auditor')),
  );
  return { businessId, actorId };
}

export async function world(): Promise<World> {
  const db = await createFreshDatabase({ part: 'historicalsecrets' });
  const first = await principal(db, 'alpha');
  const other = await principal(db, 'bravo');
  const plain = payloadDigest(comparablePayload(request));
  const keyed = requestDigest(first, request, keys).digest;
  for (const person of [first, other]) {
    // eslint-disable-next-line no-await-in-loop -- each business owns its transaction
    await db.app.withBusiness(person.businessId, async (tx) => {
      for (const [digest, at, command] of [
        [plain, CUTOFF, 'secret.set'],
        [keyed, '2026-01-01T00:00:00Z', 'secret.set'],
        [plain, '2026-01-02T00:00:00.000001Z', 'secret.set'],
        ['0'.repeat(64), CUTOFF, 'secret.set'],
        [plain, CUTOFF, 'task.create'],
      ]) {
        // eslint-disable-next-line no-await-in-loop -- fixture inserts one operation at a time
        await tx.query(
          `insert into operations (business_id,id,actor_id,operation_id,command,
          payload_digest,outcome,result,created_at) values ($1,$2,$3,$4,$5,$6,'applied','{}',$7::text::timestamptz)`,
          [person.businessId, randomUUID(), person.actorId, randomUUID(), command, digest, at],
        );
      }
      await tx.query(
        `insert into audit_events (business_id,id,actor_id,command,payload_digest,
        outcome,seq,hash) values ($1,$2,$3,'secret.set',$4,'applied',1,$5)`,
        [person.businessId, randomUUID(), person.actorId, plain, '0'.repeat(64)],
      );
    });
  }
  await db.closeSessions();
  await db.admin.execute(`grant usage, create on schema public to "${db.restrictedRole}"`);
  await db.admin.execute(`alter table public.operations owner to "${db.restrictedRole}"`);
  return { db, owner: asRole(db.admin, db.restrictedRole), first, other, plain, keyed };
}

export async function snapshot(db: FreshDatabase): Promise<readonly unknown[]> {
  return await db.admin.execute(`select to_jsonb(o) as row from public.operations o order by id`);
}
export async function guards(db: FreshDatabase): Promise<readonly unknown[]> {
  return await db.admin.execute(`select c.relrowsecurity, c.relforcerowsecurity, t.tgenabled
    from pg_class c join pg_trigger t on t.tgrelid = c.oid
    where c.oid = 'public.operations'::regclass and not t.tgisinternal`);
}
