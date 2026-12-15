// SPDX-License-Identifier: AGPL-3.0-only
import type { CredentialKeysDecision } from '../../packages/core-records/src/authority/credential-keys.ts';
import { wrapHistoricalSecretDigest } from '../../packages/core-records/src/authority/historical-secret-digest.ts';
import type { AdminConnection } from '../../packages/core-records/src/tenancy/database.ts';

type Execute = AdminConnection['execute'];
interface StoredDigest {
  readonly id: string;
  readonly business_id: string;
  readonly actor_id: string;
  readonly payload_digest: string;
}
export interface SecretDigestReceipt {
  readonly cutoff: string;
  readonly businesses: readonly { readonly businessId: string; readonly rewritten: number }[];
  readonly rewritten: number;
}

/** The caller must establish the deployment boundary; no guessed or moving default. */
export function secretDigestCutoff(value: string | undefined, now: number = Date.now()): string {
  if (value === undefined || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/u.test(value)) {
    throw new Error('SECRET_DIGEST_CUTOFF_REQUIRED');
  }
  const instant = Date.parse(value);
  if (!Number.isFinite(instant) || new Date(instant).toISOString() !== value || instant >= now) {
    throw new Error('SECRET_DIGEST_CUTOFF_INVALID');
  }
  return value;
}

async function storageTableSafe(execute: Execute): Promise<boolean> {
  const [table] = await execute<{ readonly safe: boolean }>(`select
    c.relkind = 'r' and not c.relhasrules and not c.relispartition and not c.relhassubclass
    and not exists (select 1 from pg_inherits i where i.inhrelid = c.oid or i.inhparent = c.oid)
    and c.relowner = (select oid from pg_roles where rolname = current_user)
    and c.relrowsecurity and c.relforcerowsecurity as safe
    from pg_class c where c.oid = 'public.operations'::regclass`);
  return table?.safe === true;
}

/** Fail before reading fingerprints if an unreviewed mechanism can copy or change them. */
async function requireStorage(execute: Execute, paused = false): Promise<boolean> {
  const tableSafe = await storageTableSafe(execute);
  const [triggers] = await execute<{ readonly safe: boolean; readonly publisher: boolean }>(
    `select
    count(*) in (1, 2) and count(*) filter (where tgname = 'operations_append_only') = 1
    and bool_and(
      (tgname = 'operations_append_only' and tgenabled = 'O' and tgtype = 27
        and tgfoid = 'public.refuse_append_only()'::regprocedure
        and tgqual is null and tgnargs = 0)
      or (tgname = 'operations_live_screen' and tgenabled = $1 and tgtype = 29
        and tgfoid = to_regprocedure('public.live_screen_changed()')
        and tgqual is null and tgnargs = 1
        and encode(tgargs, 'hex') = '636f7272656374696f6e2d6f7065726174696f6e00'
        and tgconstraint = 0 and tgparentid = 0
        and not tgdeferrable and not tginitdeferred and tgattr = ''::int2vector)) as safe,
    count(*) filter (where tgname = 'operations_live_screen') = 1 as publisher
    from pg_trigger where tgrelid = 'public.operations'::regclass and not tgisinternal`,
    [paused ? 'D' : 'O'],
  );
  const [copies] = await execute<{ readonly unsafe: boolean }>(`select
    exists (select 1 from pg_publication_tables where schemaname = 'public' and tablename = 'operations')
    or exists (
      select 1 from pg_event_trigger e
      join pg_proc p on p.oid = e.evtfoid
      join pg_namespace n on n.oid = p.pronamespace
      where e.evtenabled <> 'D' and not exists (
        select 1 from (values
          ('pgrst_ddl_watch', 'pgrst_ddl_watch', 'ddl_command_end', null::text[]),
          ('pgrst_drop_watch', 'pgrst_drop_watch', 'sql_drop', null::text[]),
          ('issue_pg_cron_access', 'grant_pg_cron_access', 'ddl_command_end', array['CREATE EXTENSION']),
          ('issue_pg_graphql_access', 'grant_pg_graphql_access', 'ddl_command_end', array['CREATE EXTENSION']),
          ('issue_pg_net_access', 'grant_pg_net_access', 'ddl_command_end', array['CREATE EXTENSION']),
          ('issue_graphql_placeholder', 'set_graphql_placeholder', 'sql_drop', array['DROP EXTENSION'])
        ) known(name, function, event, tags)
        where e.evtname = known.name and n.nspname = 'extensions' and p.proname = known.function
          and e.evtevent = known.event and e.evttags is not distinct from known.tags
          and e.evtenabled = 'O' and p.pronargs = 0 and p.prorettype = 'event_trigger'::regtype
          and e.evtowner = (select oid from pg_roles where rolname = 'supabase_admin')
          and p.proowner = e.evtowner
      )
    ) as unsafe`);
  if (!tableSafe || triggers?.safe !== true || copies?.unsafe !== false) {
    throw new Error('SECRET_DIGEST_STORAGE_UNEXPECTED');
  }
  return triggers.publisher;
}

const ELIGIBLE = `command = 'secret.set' and created_at <= $1::timestamptz
  and payload_digest ~ '^[0-9a-f]{64}$' and payload_digest <> repeat('0', 64)`;

async function rewrite(
  execute: Execute,
  cutoff: string,
  keys: Extract<CredentialKeysDecision, { readonly ok: true }>,
): Promise<SecretDigestReceipt> {
  const rows = await execute<StoredDigest>(
    `select id, business_id, actor_id, payload_digest
    from public.operations where ${ELIGIBLE} order by id`,
    [cutoff],
  );
  const counts = new Map<string, number>();
  for (const row of rows) {
    const digest = wrapHistoricalSecretDigest(
      { businessId: row.business_id, actorId: row.actor_id },
      row.payload_digest,
      keys.keys,
    );
    // Only the new keyed value is sent. An old fingerprint must never reach an error parameter.
    // eslint-disable-next-line no-await-in-loop -- one locked row update is checked before the next
    const changed = await execute<{ readonly valid: boolean }>(
      `update public.operations
      set payload_digest = $2 where id = $1
      returning command = 'secret.set' and created_at <= $3::timestamptz
        and business_id = $4::uuid and actor_id = $5::uuid as valid`,
      [row.id, digest, cutoff, row.business_id, row.actor_id],
    );
    if (changed.length !== 1 || changed[0]?.valid !== true)
      throw new Error('SECRET_DIGEST_ROW_CHANGED');
    counts.set(row.business_id, (counts.get(row.business_id) ?? 0) + 1);
  }
  const [remaining] = await execute<{ readonly count: string }>(
    `select count(*)::text as count
    from public.operations where ${ELIGIBLE}`,
    [cutoff],
  );
  if (remaining?.count !== '0') throw new Error('SECRET_DIGEST_ROWS_REMAIN');
  return {
    cutoff,
    rewritten: rows.length,
    businesses: [...counts].map(([businessId, rewritten]) => ({ businessId, rewritten })),
  };
}

/** Offline owner-only maintenance. Transactional DDL restores both guards on failure too. */
export async function migrateSecretDigests(
  admin: AdminConnection,
  keys: CredentialKeysDecision,
  givenCutoff: string | undefined,
): Promise<SecretDigestReceipt> {
  const cutoff = secretDigestCutoff(givenCutoff);
  if (!keys.ok) throw new Error('SECRET_DIGEST_KEYS_REQUIRED');
  try {
    return await admin.transaction(
      async (execute) => {
        await execute('set local log_parameter_max_length_on_error = 0');
        await execute("set local lock_timeout = '5s'");
        await execute('lock table public.operations in access exclusive mode');
        const publisher = await requireStorage(execute);
        // The reviewed publisher is paused before fingerprints are read or rewritten.
        // Transactional DDL restores it on rollback; every other trigger stays refused.
        if (publisher) {
          await execute('alter table public.operations disable trigger operations_live_screen');
          await requireStorage(execute, true);
        }
        await execute('alter table public.operations no force row level security');
        await execute('set local row_security = off');
        await execute('alter table public.operations disable trigger operations_append_only');
        const receipt = await rewrite(execute, cutoff, keys);
        await execute('alter table public.operations enable trigger operations_append_only');
        await execute('alter table public.operations force row level security');
        await requireStorage(execute, publisher);
        if (publisher) {
          await execute('alter table public.operations enable trigger operations_live_screen');
          await requireStorage(execute);
        }
        return receipt;
      },
      { oneCommandEach: true },
    );
  } catch {
    // Driver errors include SQL parameters. Neither values nor fingerprints belong in output.
    throw new Error('SECRET_DIGEST_MIGRATION_REFUSED');
  }
}
