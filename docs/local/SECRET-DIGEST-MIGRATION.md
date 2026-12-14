# Historical secret operation fingerprints

The offline command `scripts/ops/migrate-secret-digests.ts` keys historical
`secret.set` fingerprints in `public.operations`. It never opens a secret
value. It uses the deployment's existing credential keyring and binds each
fingerprint to the row's business and actor. Retries can recognise the wrapped
plain or keyed fingerprint while the necessary keys remain held.

This command does not change `audit_events`, its hashes or its chain. Those
copies, exports, backups and WAL still need the remediation decision tracked
in #3073. Completing this command alone does not resolve #2420's whole exposure.

## Order and authority

1. Obtain the owner's decision to rewrite historical operation fingerprints,
   the approved cutoff, and agreement to keep the necessary retired keys.
   Production counts and execution need separate authorisation.
2. Deploy the schema migration and replay comparator together before running
   this command. Older application versions cannot replay tagged rows.
3. Stop the application. Use the table owner through a direct database
   connection. It may be a non-superuser and need not bypass row security.
4. Set the approved cutoff to an instant after the deployment that first
   keyed new secret values. Establish that boundary from the deployment
   receipt. The command cannot infer it from unversioned historical hashes.
5. Run the command once. Keep its count-only receipt with the ticket. Retry
   only with the same cutoff and deployment keyring.
6. Restart the application with the comparator and keyring present. Resolve
   backup retention and rotation separately. A restore can bring old hashes
   back; it requires the same migration decision and cutoff review.

There is no automatic run during schema migration or deployment. Production
execution remains held for the owner. Do not put keys or a database URL in a
command argument, ticket or log. Refer to the approved Bitwarden item names
when recording custody, never their contents.

## Configuration

Supply `DATABASE_ADMIN_URL` and `SECRET_DIGEST_CUTOFF` through the environment.
The cutoff is required, is strictly before the run, and uses the UTC format
`YYYY-MM-DDTHH:mm:ss.sssZ`. There is no default or automatic advance. Rows
created after it, including a microsecond after it, are unchanged.

Supply `DELEGATION_CREDENTIAL_KEY_ID` and `DELEGATION_CREDENTIAL_KEYS` through
the environment, or name an existing file with
`DELEGATION_CREDENTIAL_KEY_FILE`. Partial inline configuration is refused.
The command never generates a key file. Every serving process needs the same
keyring, including the retired keys required by historical retries.

With those settings handed over securely, run:

```sh
node scripts/ops/migrate-secret-digests.ts
```

The command accepts no arguments. Its JSON receipt contains the cutoff,
rewritten count and counts by business identifier. It prints no secret,
fingerprint, key or connection detail. A refusal exits 1 with a fixed message.
Inspect the configured cutoff, owner role and schema against the approved
procedure; do not enable parameter logging to diagnose it.

## Transaction guarantees

The command sets `log_parameter_max_length_on_error` to zero locally and
locks `operations` with a five-second `lock_timeout`. A lock conflict refuses
the run. It refuses an unexpected owner, row-security state, user trigger, rewrite rule, inheritance,
unreviewed enabled event trigger or logical publication covering the table.
The only event-trigger exceptions are the six Supabase platform triggers
from image `17.6.1.134`: `pgrst_ddl_watch`, `pgrst_drop_watch`,
`issue_pg_cron_access`, `issue_pg_graphql_access`, `issue_pg_net_access` and
`issue_graphql_placeholder`. Their exact `extensions` function names,
`supabase_admin` trigger/function ownership, event types, command tags and
ordinary firing mode must match. An unfamiliar platform version refuses
until its catalogue is reviewed; this command never disables its triggers.

Under the exclusive lock it temporarily removes forced row security for the
owner and disables only `operations_append_only`. It changes only eligible
`payload_digest` columns, updating by row identifier. It never sends an old
fingerprint as a SQL parameter. Both guards are restored and checked before
commit. An error rolls back the data and the temporary guard changes.
Runtime privileges and policies remain unchanged. No foreign-key trigger is
disabled. Zero sentinels and tagged rows are left alone. The same cutoff run
again changes nothing.

An unexpected staging guard or publication is a refusal, not permission to
remove it. Agree a separate reviewed procedure for that installation.

## Copy inventory and limits

`register-store.ts` reads the operation fingerprint for replay;
`envelope.ts` writes it. `live-correction-effect.ts` also writes operations,
for non-secret commands. Proposal versions, gates and gate decisions have
other payload digests computed from proposal or decision bodies. They do not
copy the `secret.set` operation fingerprint.

`audit.ts` writes an audit copy. Historical audit rows are deliberately
unchanged here. The hash function includes that stored fingerprint, and audit
read functions return it. The privacy find-copies exporter can export public
rows, including these two tables. `backup-dump.mjs` dumps the public schema.
Existing dumps, exports and WAL are not erased by an update. These are known
remaining copies for #3073, not evidence that the database has been scrubbed.

The database tests compare every operation field before and after, prove
that audit rows remain byte-identical, exercise real lock contention and
rollback, and run the maintenance transaction as a non-superuser owner.
Those are local proofs, not authorisation or evidence of a production run.

The disposable-image proof is
`tests/tenancy/historical-secret-digest-supabase.proof.ts`. Against a loopback
`17.6.1.134` container only, give it `DATABASE_ADMIN_URL` for the synthetic
`supabase_admin` login through the environment. It reads the image's actual
platform function definitions into fresh migrated test databases and runs
maintenance in a separate non-superuser `postgres` login. It proves a
successful rewrite, unchanged audit rows, a no-op rerun and drift refusals.
Run with `node tests/tenancy/historical-secret-digest-supabase.proof.ts`; never
point this fixture at an existing installation.
