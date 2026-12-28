# Realtime guard and stored string settings

<!-- SPDX-License-Identifier: AGPL-3.0-only -->

The static migration guard had a gap. A SQL string could contain a stored
`standard_conforming_strings` setting without being valid SQL itself. The guard
skipped that decoded text when PostgreSQL's lexer rejected it. The array from
the review of [#3049](https://github.com/LaunchAstro/ops-astro/pull/3049), tracked
in [#3055](https://github.com/LaunchAstro/ops-astro/issues/3055), reproduces this:

```sql
'{standard_conforming_strings=off,x=don''t}'::text[]
```

## What the local proof establishes

`tests/tenancy/realtime-catalog-settings.test.ts` creates its own empty database
and applies a synthetic migration through the real `applyMigrations` runner.
That migration inserts the array into `pg_catalog.pg_db_role_setting`, scoped to
the current database and current owner role. On disposable PostgreSQL 17.11:

- The migration owner's catalog write succeeds. The runner's authority and
  transaction checks do not prohibit it.
- The existing migration connection retains `standard_conforming_strings=on`.
  A fresh raw PostgreSQL connection inherits `off`. The unknown `x` entry emits
  a warning but does not prevent login or application of the recognised setting.
- The new connection executes a PL/pgSQL body containing an ordinary SQL string
  with backslash-escaped quotes and `realtime.send(..., false)`. A local function
  with that signature records `private=false`; the private control records
  `true`. This proves execution and the flag, not hosted Realtime delivery.
- The unprivileged application login cannot write the catalog: PostgreSQL
  refuses it with `42501`.
- A fresh connection through the product's `connectAsAdmin` still reports `on`.
  `packages/core-records/src/tenancy/driver.ts` explicitly sets this parameter
  at startup, overriding the stored default. The same driver opens runtime
  connections. This investigation does not demonstrate a bypass of that control.
- Cleanup closes the proof's connections, drops its database and checks that
  the database's setting row is gone. No cluster-wide default is changed.

Local migration authority therefore does not close the static guard gap.
Unprivileged-role denial and the product driver's startup setting are additional
protections. No hosted database privileges or settings were inspected or changed.

## Guard policy

`tests/support/private-realtime-sends.ts` now checks every decoded identifier
and string before trying to lex a string as SQL. It refuses text containing
`standard_conforming_strings`, `pg_db_role_setting`, `pg_settings`, `proconfig`
or `setconfig`. The latter two include bare assignment columns. Lower-casing
and removing backslashes and double quotes also catches PostgreSQL array input
escapes and quoted elements. PostgreSQL's parser still decodes SQL escape,
Unicode and continued strings first.

This is deliberately conservative. Reads of these setting stores and ordinary
data containing these names are refused too, including a whole literal function
body that mentions them. All current migrations pass. Unrelated `pg_proc`
reads, other non-SQL data and outer SQL comments remain supported.

The policy covers direct INSERT, UPDATE and COPY forms, CTEs, function bodies,
literal dynamic SQL and non-lexing string fragments containing a prohibited
name. It does not evaluate arbitrary expressions. Names assembled from separate
fragments, OID-based access, hex-decoded SQL, renamed catalogs and SQL obtained
at runtime still need review. A static check is not a sandbox for a superuser.
Existing SQL/PLpgSQL, Unicode, private-send controls and real-caller mutations
remain in `tests/tenancy/realtime-sends-stay-private.test.ts`.

## Repeat the proof

Use a disposable local PostgreSQL server and the repository's database test
setup. With its `DATABASE_URL` and `DATABASE_ADMIN_URL` set, run:

```sh
pnpm exec vitest run tests/tenancy/realtime-sends-stay-private.test.ts \
  tests/tenancy/realtime-catalog-settings.test.ts --maxWorkers=2
```

The database case also says it is a database suite, in its own first lines. A run
without a database skips that case and proves only the static checks. Before
the fix, the added cases failed because prohibited input was accepted, including
the database case after the session-boundary reproduction completed. This change
adds no schema migration and changes no runtime or hosted setting.
