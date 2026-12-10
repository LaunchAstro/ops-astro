// SPDX-License-Identifier: AGPL-3.0-only
// Run only against a disposable loopback Supabase image, with DATABASE_ADMIN_URL in the environment.
import assert from 'node:assert/strict';
import { connectAsAdmin } from '../../packages/core-records/src/tenancy/database.ts';
import { migrateSecretDigests } from '../../scripts/ops/secret-digest-migration.ts';
import { CUTOFF, keys, snapshot, world } from './historical-secret-digest-world.ts';

const url = new URL(process.env['DATABASE_ADMIN_URL'] ?? 'about:blank');
assert.equal(process.argv.length, 2);
assert.equal(url.hostname, '127.0.0.1');
assert.equal(url.username, 'supabase_admin');
assert.equal(url.pathname, '/postgres');
const source = connectAsAdmin(url.toString(), { source: 'harness' });
const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;
const literal = (value: string) => `'${value.replaceAll("'", "''")}'`;
interface Event {
  readonly evtname: string;
  readonly evtevent: string;
  readonly evttags: readonly string[] | null;
  readonly function: string;
  readonly definition: string;
  readonly owner: string;
  readonly function_owner: string;
}

async function shippedEvents(): Promise<readonly Event[]> {
  const events = await source.execute<Event>(`select e.evtname, e.evtevent, e.evttags,
    e.evtfoid::regprocedure::text as function, pg_get_functiondef(e.evtfoid) as definition,
    e.evtowner::regrole::text as owner, p.proowner::regrole::text as function_owner
    from pg_event_trigger e join pg_proc p on p.oid=e.evtfoid
    where e.evtenabled='O' order by e.evtname`);
  assert.equal(events.length, 6, 'unexpected image event-trigger inventory');
  return events;
}

async function prove(events: readonly Event[], drift: string | undefined): Promise<void> {
  const w = await world();
  const ownerUrl = new URL(url);
  ownerUrl.pathname = `/${w.db.name}`;
  ownerUrl.username = 'postgres';
  const owner = connectAsAdmin(ownerUrl.toString(), { source: 'harness' });
  try {
    await w.db.admin.execute('create schema extensions');
    for (const e of events) {
      // eslint-disable-next-line no-await-in-loop -- replay the image's actual function definitions
      await w.db.admin.execute(e.definition);
      // eslint-disable-next-line no-await-in-loop -- preserve platform ownership
      await w.db.admin.execute(`alter function ${e.function} owner to ${quote(e.function_owner)}`);
      const tags = e.evttags === null ? '' : `when tag in (${e.evttags.map(literal).join(',')})`;
      // eslint-disable-next-line no-await-in-loop -- each trigger follows its function
      await w.db.admin.execute(`create event trigger ${quote(e.evtname)} on ${e.evtevent}
        ${tags} execute function ${e.function}`);
      // eslint-disable-next-line no-await-in-loop -- preserve platform ownership
      await w.db.admin.execute(
        `alter event trigger ${quote(e.evtname)} owner to ${quote(e.owner)}`,
      );
    }
    await w.db.admin.execute('grant usage, create on schema public to postgres');
    await w.db.admin.execute('alter table public.operations owner to postgres');
    if (drift) await w.db.admin.execute(drift);
    const before = await snapshot(w.db);
    const audit = await w.db.admin.execute('select to_jsonb(a) from audit_events a order by id');
    const [role] = await owner.execute(`select session_user, current_user, rolsuper
      from pg_roles where rolname=current_user`);
    assert.deepEqual(role, { session_user: 'postgres', current_user: 'postgres', rolsuper: false });
    if (drift) {
      await assert.rejects(
        migrateSecretDigests(owner, keys, CUTOFF),
        /SECRET_DIGEST_MIGRATION_REFUSED/u,
      );
      assert.deepEqual(await snapshot(w.db), before);
    } else {
      assert.equal((await migrateSecretDigests(owner, keys, CUTOFF)).rewritten, 4);
      assert.equal((await migrateSecretDigests(owner, keys, CUTOFF)).rewritten, 0);
    }
    assert.deepEqual(
      await w.db.admin.execute('select to_jsonb(a) from audit_events a order by id'),
      audit,
    );
  } finally {
    await owner.close();
    await w.db.drop();
  }
}

try {
  const events = await shippedEvents();
  await prove(events, undefined);
  console.log('Supabase shipped event functions: postgres login maintenance and rerun PASS');
  for (const drift of [
    'alter event trigger pgrst_ddl_watch rename to unreviewed_watch',
    'alter function extensions.pgrst_ddl_watch() owner to postgres',
    'alter function extensions.pgrst_ddl_watch() set schema public',
    'alter event trigger pgrst_ddl_watch enable always',
  ]) {
    // eslint-disable-next-line no-await-in-loop -- each drift gets its own database
    await prove(events, drift);
  }
  console.log('Supabase event-trigger drift: 4 refusals, rows and audit unchanged PASS');
} finally {
  await source.close();
}
