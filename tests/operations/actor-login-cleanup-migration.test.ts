// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: The actor cleanup trigger upgrades existing mappings, permits deactivation, and refuses reactivation while provider cleanup holds the subject lock.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { createFreshDatabase } from '../support/fresh-database.ts';
import { hold } from '../support/lock-wait-race.ts';

it('the cleanup trigger upgrades existing agent mappings and permits deactivation while refusing reactivation', async () => {
  const db = await createFreshDatabase({ part: 'actorcleanupupgrade' });
  const [business, actor] = [randomUUID(), randomUUID()];
  const login = randomUUID();
  const mapping = randomUUID();
  const subject = randomUUID();
  try {
    await existingMapping(db, business, actor, login, mapping, subject);
    const migration = readFileSync(
      new URL('../../migrations/20261214065100_actor_login_cleanup_lock.sql', import.meta.url),
      'utf8',
    );
    await db.admin.execute(migration);
    const [existing] = await db.admin.execute<{ active: boolean }>(
      'select active from public.actor_logins where id = $1',
      [mapping],
    );
    expect(existing?.active).toBe(true);
    const cleanup = await hold(db, async (execute) => {
      await execute(`select pg_advisory_xact_lock(hashtextextended('supabase:' || $1, 0))`, [
        subject,
      ]);
    });
    try {
      await db.app.withBusiness(business, async (tx) => {
        await tx.query(
          'update public.actor_logins set active = false, deactivated_at = clock_timestamp() where business_id = $1 and id = $2',
          [business, mapping],
        );
      });
      await expect(
        db.app.withBusiness(business, async (tx) => {
          await tx.query(
            'update public.actor_logins set active = true, deactivated_at = null where business_id = $1 and id = $2',
            [business, mapping],
          );
        }),
      ).rejects.toMatchObject({ code: '55P03' });
    } finally {
      await cleanup.letGo();
    }
    const [after] = await db.admin.execute<{ active: boolean }>(
      'select active from public.actor_logins where id = $1',
      [mapping],
    );
    expect(after?.active).toBe(false);
  } finally {
    await db.drop();
  }
}, 180_000);

async function existingMapping(
  db: Awaited<ReturnType<typeof createFreshDatabase>>,
  business: string,
  actor: string,
  login: string,
  mapping: string,
  subject: string,
): Promise<void> {
  await db.admin.execute('drop trigger actor_logins_subject_not_in_cleanup on public.actor_logins');
  await db.admin.execute(
    `insert into public.businesses (business_id, id, key, name) values ($1,$1,'upgrade','Upgrade')`,
    [business],
  );
  await db.app.withBusiness(business, async (tx) => {
    await tx.query(
      `insert into public.actors (business_id,id,kind,active) values ($1,$2,'agent',true)`,
      [business, actor],
    );
    await tx.query(
      `insert into public.logins (business_id,id,provider,subject) values ($1,$2,'supabase',$3)`,
      [business, login, subject],
    );
    await tx.query(
      `insert into public.actor_logins (business_id,id,login_id,actor_id,linked_by_actor_id,active)
        values ($1,$2,$3,$4,$4,true)`,
      [business, mapping, login, actor],
    );
  });
}
