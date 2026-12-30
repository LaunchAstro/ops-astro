<!-- SPDX-License-Identifier: AGPL-3.0-only -->

# The local slice's data layer

The real Postgres the working slice runs on, the schema it carries, and how to
start, migrate, seed and prove it. It is local only. Nothing here is a
deployment, and nothing here is the Hub's `supabase_*` database or the draft's.

## Owned resources

| Thing     | Identity                                                                                                          |
| --------- | ----------------------------------------------------------------------------------------------------------------- |
| Container | `ops-astro-local-pg`                                                                                              |
| Image     | `postgres@sha256:b0f9560…2b24`, Postgres 17, the digest pinned in [supply-chain-pins.md](../supply-chain-pins.md) |
| Address   | `127.0.0.1:54390`                                                                                                 |
| Volume    | `ops-astro-local-pgdata-17`, mounted at `/var/lib/postgresql/data`                                                |
| Database  | `ops_astro_local`                                                                                                 |

The local database runs the hosted database's major, 17 (S0-7). Its volume is
named for the major because a cluster one major wrote, the other refuses to
open. A tree from before S0-7 ran 18 on `ops-astro-local-pgdata`, mounted at
`/var/lib/postgresql`; `db-up.sh` replaces that container, starts an empty 17
cluster on the new volume and leaves the old volume as it was. Migrate and
seed again after the switch.

## Roles, and the two URLs

`scripts/local/db-up.sh` writes both into `.local/db.env`, which is gitignored.

- `DATABASE_ADMIN_URL` is the owner. The migrations, the seed and the test
  harness use it, and the harness creates a throwaway database per run.
- `DATABASE_URL` is the runtime role `app`, a member of the group role
  `ops_astro_app` that the migrations grant to. It owns nothing, may create
  nothing, not even a temporary table in `pg_temp`, and cannot bypass row
  security.

With two roles, the server refuses runtime DDL, so no convention has to forbid
it. `force row level security` is then the barrier itself, not the last line of
one.

The [API metadata inventory](API-METADATA.md) distinguishes catalogue SQL
from OpenAPI and GraphQL visibility. Revoking table grants does not hide
column defaults, enum labels, object names or shared descriptions from SQL.
Its synthetic container proof records the remaining channels and fix tickets.

## Commands

Node 24 must be on the path, as [the slice's prerequisites](README.md#prerequisites)
state; the major is pinned in `.nvmrc`.

```sh
bash scripts/local/db-up.sh      # start it; idempotent; writes .local/db.env
node scripts/db-migrate.mjs      # apply every migration in migrations/, in order, once each
node scripts/local/db-admit.mjs  # guard and mark it, before auth-seed.mjs (new database: LOCAL_SEED_MADE_UP=confirm)
node scripts/local-seed.mjs      # people and grants
bash scripts/local/db-down.sh    # stop the container; the volume is untouched

set -a; . ./.local/db.env; set +a
pnpm exec vitest run             # the whole suite, against this server
```

`db-down.sh` never removes the volume. To delete the data, run
`docker rm -f ops-astro-local-pg && docker volume rm ops-astro-local-pgdata-17`.

## Upgrade

The supported upgrade is the application stopped while it runs: stop the API
and GoTrue, run `node scripts/db-migrate.mjs` (`pnpm db:migrate`), then start
GoTrue and the API again. [README.md, "Start it"](README.md#start-it) has the
commands. A migration run beside a live application can go wrong in ways
no single migration can rule out. 0030 alone had two (SOL-R3R-1 and
SOL-R3R2-1), so the runner checks the rule rather than leaving it to this page,
within the limit below.

When at least one migration is pending, the runner
(`packages/core-records/src/tenancy/migrate.ts`) opens its one transaction
and, before any file runs, does three things in this order.

1. It bounds every lock wait in the transaction to 5 s
   (`select set_config('lock_timeout', '5000ms', true)`, for the transaction
   only).
2. It locks every ordinary and partitioned table in the `ops` and `public`
   schemas in ACCESS EXCLUSIVE mode, in one `LOCK TABLE` statement, in schema
   and name order, each named `ONLY` so the lock never reaches an inheritance
   child or partition in another schema. Those are the schemas the migrations own. Supabase's own
   (`auth`, `storage`, `realtime`) are never locked. The list is read from the
   catalogue on each attempt, not from the files, so no table a file alters can
   be missed. Tables the pending files create need no lock: they do not exist
   yet.
3. It reads `pg_stat_activity` for every client backend on its own database
   except its own (`datname = current_database()`,
   `backend_type = 'client backend'`, `pid <> pg_backend_pid()`), and counts
   the ones that could be using the old schema: `state` other than `idle` (a
   null state counts), a transaction open (`xact_start` set, including idle or
   aborted in one), or any lock held or awaited in `pg_locks`. If it finds any,
   it throws `MigrationRefused`, which names each by pid, login, application
   name, client address, start time, state, transaction start and the locks it
   holds.

**The rule: a session idle with no transaction and no lock passes.** That is
what a transaction-mode pooler keeps open. On hosted staging, Supavisor holds
one idle backend per runtime login (port 6543) and opens a new one within
100 ms when it is ended, so a rule that counted any session could never pass
there (#1984, 19 October 2026). Such a backend cannot be mid-work on the old
schema. Any statement it starts on a table in `ops` or `public` waits on the
run's locks, and once the run commits, it reads the new schema. A session
that is already waiting on the run's locks when the runner looks still counts,
and the run refuses naming it, applying nothing. A function takes no lock, so
its transaction, or the same statement, may already have run an old definition
(S2007-3), and `pg_stat_activity` cannot tell one statement from several sent
in one message. Once the run has rolled back, the waiting statement finishes on
the old schema. A session in a transaction refuses whatever it has done, and
so does one holding any lock, an advisory lock included.

A refused run has applied nothing and written no ledger row. The CLI prints
the refusal and each session and exits 2. The rule applies to any client
session: the application login, GoTrue (which connects as `postgres` on the
local install), a `psql` you left open, another tool. None of them can be
told apart from an application safely, and there is no flag, environment
variable or option that skips the check. The one exception is hosted
Supabase's own services, which never stop: sessions whose login is exactly
`authenticator`, `pgbouncer`, `supabase_admin`, `supabase_auth_admin` or
`supabase_storage_admin` are left out of the count, so on hosted Supabase it
does not see Data API, Auth, Storage or Realtime traffic, and none of those roles exists on
the local install. With nothing pending it does not
look at all, so an up-to-date install with the application running passes.

**A lock wait that times out is retried, then refused.** `lock_timeout` bounds
the run's own `LOCK TABLE` and every file's statements. A wait that passes it
(SQLSTATE `55P03`) rolls the run back whole, as any failure does. The runner
waits 10 s and runs it again from the ledger read, three attempts in all. After
the third, it throws `MigrationLockTimeout`. That error names the attempts, the
timeout, the pause and the sessions that counted at a look taken after the last
attempt. The CLI prints it like `MigrationRefused` and exits 2. The 10 s pause
gives a transient reader time to finish; it is not for a pool to drain, which
Supavisor's never does. The attempts, timeout and pause are options of
`migrate` and `applyMigrations` for the tests; `db-migrate.mjs` passes none.
The retry composes with the shared-role retry below, which keeps its own
schedule. Every refusal says nothing was applied and names the version the
database is still at.

The runner's role must be able to lock those tables: the owner can, and so can
a role with `MAINTAIN`, `UPDATE`, `DELETE` or `TRUNCATE` on each. A lock it may
not take fails the run before any file runs, naming the version it is still
at.
The runner's role must also be able to read every session in `pg_stat_activity`:
a superuser, as `DATABASE_ADMIN_URL` is on the local install, or a member of
`pg_read_all_stats`. PostgreSQL hides another role's `backend_type` from any
other role, so a role without that would find nobody connected. With a
migration pending, the runner refuses such a role (`MigrationRoleCannotSee`)
and names the grant it needs, and the CLI exits 2.

Before commit, the runner runs every check-only migration whose name ends
in `_api_roles_...check` after the last pending file, and a pending check runs
only there, once. It uses their original SQL, including checks already
recorded in the ledger. A caller supplying a partial list must include every
applied check whenever it has pending work; an up-to-date call still applies
nothing. A new check-only migration follows
the same naming convention. The revoke migrations are excluded because they
change privileges. The checks remain a no-op on Postgres without API roles.

An applied check cannot be edited, so when a reviewed change makes an old
check's pins wrong (a policy moved to a new role, say), a new check replaces
it: a copy with the pins changed, whose leading comments carry
`-- supersedes: <id>` for the old one. Once that replacement is in the
supplied list, the runner no longer runs the old check before commit; the
old one stays in the ledger and must still be supplied. A header that names
anything but an earlier API-role check in the list refuses the run.

#### When Supabase changes its own routines

Supabase updates its Storage and Realtime schemas on a running project. The
checks pin those routines, so an update can refuse the next release that
carries a migration, whatever the migration holds. Before a release window:

1. Read production's catalogue, read only, and compare it with the newest
   check: a routine that is not pinned, a pinned one whose owner, rights,
   grants or body differ, a definer in a provider schema. Nothing new: go on.
2. Find each routine's source in the provider's public repository, and match
   the md5 of its body to production's `md5(prosrc)`. No match, no review.
3. Judge each one: what its body names, whose rights it runs with, who may
   call it, which tables fire it. If `anon`, `authenticated` or the live
   receiver gains anything in `public` by it, stop: that is a finding, not a pin.
4. For each refusing check, add one check migration that supersedes it alone,
   with the reviewed routines pinned by signature, owner and body. Never edit
   an applied file, never accept a whole schema or owner, never change the
   provider's schema.
5. In the same pull request, add the update to the hosted test's copy
   (`tests/support/hosted-storage*.sql`): refused before, accepted after, and
   an unknown routine or a changed body still refused.
6. Ask production the new check's questions, read only, before the window.

[20261222130400](../../migrations/20261222130400_api_roles_storage_routines_indirect_reach_check.sql)
and [20261222130500](../../migrations/20261222130500_api_roles_storage_routines_live_receiver_check.sql)
are the pattern (#3893).

A final reach refusal names the check and the last pending migration. The
whole batch rolled back. Correct accidental reach with a new migration that
removes it, then run the upgrade again; there is no skip flag. A deliberate
grant beyond the checks' existing allowlists requires an approved replacement
policy, tracked in [#3019](https://github.com/LaunchAstro/ops-astro/issues/3019).
Until that exists, later migrations must stay within those allowlists. These
are deploy-time checks: a grant committed by another session after the final
check is outside their coverage. They do not enforce runtime grant changes.

One run is one transaction. Every pending file's statements run in order,
each file's ledger row is written after its statements, and there is one
commit at the end, so a refused or failed run leaves the database at the
version it started at (SOL-FR6-2). A failed statement's error says so and
names that version, the last one in the ledger. Where a migration's header says a failing install "stays
at" the version before it, that means the version the run started at, which
is earlier when the run held several files. A file holding a statement
PostgreSQL will not run inside a transaction block, or one that would end the
transaction, is refused before anything runs (`OUTSIDE_A_TRANSACTION` in
`migrate.ts`). That covers every `CONCURRENTLY` index form and
`DETACH PARTITION ... CONCURRENTLY`, `VACUUM`, `DISCARD ALL`, `ALTER SYSTEM`,
database, tablespace and subscription commands, and
`ALTER DATABASE ... SET TABLESPACE`. It also covers every `REINDEX` and
`CLUSTER`, because PostgreSQL refuses them on a partitioned relation and the
text cannot say which relations are. Transaction control (`BEGIN`, `COMMIT`,
`SAVEPOINT`, `PREPARE TRANSACTION` and the rest) is refused too.
`ALTER TYPE ... ADD VALUE` is not refused: PostgreSQL runs it inside a
transaction block. A use of the new value later in the same run fails, and
rolls the run back whole, when the enum type was committed before the run, as
on every upgrade. When the type was created earlier in the same run, as on a
fresh install, the use succeeds, so a fresh-install gate cannot catch it. Ship
an `ADD VALUE` and its first use in different releases. The guard reads a
statement with the same scanner that splits the files, and that scanner reads
comments, strings, identifiers and numbers as PostgreSQL 18's lexer (`scan.l`)
does. So a nested block comment cannot hide a `COMMIT` (SOL-FR7-1), nor can
`$$` at the end of an identifier or the last `e` of a word read as an `E''`
prefix (SOL-FR9-1), nor a line comment that a lone carriage return ends, nor
an `E''` string continued on the next line (FR11-SCANNER). A word inside a
comment or a quoted string is not read as part of the statement. A piece that
is more than comments and whitespace is sent, never dropped, and so is one that
ends inside a block comment, so PostgreSQL refuses what it cannot read. None of the files on disk holds one of these.
Behind the guard, the runner sends each statement over the extended query
protocol, so if a statement the scanner read as one still holds two commands,
PostgreSQL refuses it ("cannot insert multiple commands into a prepared
statement") and the run rolls back whole (`oneCommandEach` in
`tenancy/database.ts`). After each statement the runner also asks the server
for its transaction's id. If it has changed, a statement ended the run's
transaction, so the runner stops at once and says which file and statement
did it, and that work before it in the run may be committed. That error never
says nothing was applied.

Every look is inside the transaction, after the locks. A session can get busy
after one look, so the runner looks before each file's first statement and
once more after the last ledger row, just before commit. It clears the
backend's statistics snapshot first, because otherwise a later look inside one
transaction would repeat the first. A session caught there refuses the run,
and the whole run rolls back. There is no look before the transaction: it
would refuse a lock holder at once, where the bounded wait and its retries
give a transient one time to finish. The window a look cannot close, a session
that begins a transaction after the look before commit and before the commit
completes, is closed by the locks for every table in `ops` and `public`. Its
first statement on one of them waits for the commit and then sees the new
schema. The locks are held until the one commit, so an application that is
somehow still up waits for the whole run, up to 5 s for each lock. Nothing
changes the database's `ALLOW_CONNECTIONS` or `CONNECTION LIMIT`, because a
crash between setting it and restoring it would leave the install refusing its
own application.

**The check cannot tell a stopped application from an idle one.** The API's
pool (`postgres`, `tenancy/database.ts`) opens a connection when a query needs
one, and an idle API or GoTrue may hold none between requests, or hold one
idle. A live drill on the local install saw none from a running, healthy API
and GoTrue, and one from the API right after a request to `/api/health`. So an
idle application passes the check. Its next statement on a locked table waits
for the run and then sees the new schema; one outside `ops` and `public` does
not wait. Stopping the API and GoTrue is the operator's step, as README.md's
upgrade steps give it, and a script that upgrades must stop them itself before
`db:migrate`; the runner's check is a backstop, not the stop.

`tests/tenancy/migration-runner-guard.test.ts` holds real sessions open against
databases at 0023 and at the head. It covers the refusal with the application
login mid-transaction, with other client sessions mid-transaction, the ledger
and schema unchanged after it, the apply once they close, the apply beside an
idle pooled session, a held lock refused after the bounded retries, a query
that arrives mid-run and waits refusing the run and then reading the old
schema, an up-to-date install
with the application connected, a session that starts a transaction inside a
migration, one that does so during the second of two pending files and a
failure in the second of two (neither leaves the first), the refusal of each
statement the transaction cannot hold, the strict reader that counts an idle
session too, and the CLI, the lock-timeout refusal included.
`tests/ci/staging-hosted-roles.test.ts` covers a platform login holding a lock
outside `ops` and `public`, which neither refuses nor delays the run.
The test harness's `closeSessions()` ends its own application pool before a
test migrates. Nothing in the runner has a bypass.

## What the schema is

`migrations/` is the authority. It holds every migration from `0001_tenancy`
onward, `db-migrate.mjs` applies whatever is in it in order, and the prefix
harness below reads the same directory. No number here says which migration is
the last one, because the next migration would make it wrong.
`tests/tenancy/tenancy-conformance.test.ts`,
`tests/tenancy/restricted-calls-prefixes.suite.ts` and
`tests/tenancy/restricted-calls.test.ts` all read the list from `migrations/`,
so a new migration edits none of them.

A migration is `migrations/<id>_<name>.sql`, a regular file, the name lower
case, digits and underscores. A new migration's ID is the UTC time it was
written, to the second, as fourteen digits starting `20`:
`20261002013000_task_labels.sql` for 01:30:00 UTC on 2 October 2026. Lanes
writing migrations at once then pick different IDs without asking each other.
The migrations written before that, `0001` up to the last four-digit one, keep
their numbers: an applied migration is never renamed. Every four-digit ID sorts
before every timestamp, and the four-digit range has no gap. Until the first
timestamp is on `main`, the check below also passes a new four-digit ID that
leaves no gap; after it, a four-digit ID sorts before `main`'s newest and is
refused.

Two places hold the rule (`packages/core-records/src/tenancy/migration-ids.ts`).
The runner refuses a directory holding a malformed `.sql` name, one that is not
a regular file, or one ID twice. The `commit messages and provenance` check
(`scripts/migration-ids.mjs`) runs on a pull request and again in the merge
queue. It judges every commit on the first-parent line from the base to the
head against that commit's own first parent, and the head against the base as
a whole: a pull request's merge with `main` as it stood when GitHub built the
merge, and in the queue, the run that holds, each entry against `main` and the
entries queued ahead of it. It refuses a duplicate ID, a migration that sorts
before the newest one already there, a gap in the four-digit range, a file that
is not a regular, non-executable file, a name ending in an upper-case `.SQL`
(a Mac checkout folds it onto the `.sql` of the same name), and a timestamp
more than an hour ahead of the clock (local time written as UTC). A migration not yet on `main` that fails it takes
a new timestamp; one on `main` is never renamed. The runner itself still
applies whatever is pending, in ID order, even below its ledger's newest, and
nothing checks a push to `main` that bypasses the queue: a database that ran a
migration before it reached `main` is out of step.

The upgrade drill (`pnpm verify:upgrade-drill`) fails a migration that changes a
row an installation already holds. A migration that does so on purpose, such as
a slot reservation or a field's owners, says so in
`migrations/<version>.changes.json`, beside the file: a list of
`{ "table", "columns", "where" }`. The drill excuses a changed row only where
that predicate picked it before the upgrade and the row differs in those columns
alone, and it fails a declaration whose change never happened
(`scripts/local/upgrade-drill-changes.mjs`). Every other reader of `migrations/`
reads `.sql` files only.

The drill seeds through an older commit's own commands, on the packages that
commit's lockfile names, and it never downloads one. Where a package is missing,
or the registry's record pnpm checks it against, the drill stops and names the
command that fetches both:
`node scripts/local/upgrade-drill-fetch.mjs`, which with no `--commit` covers
the versions the suites start from.

The first seven, `0001_tenancy` to `0007_command_envelope`, are the tenancy,
identity, grant, record and command-envelope spine ported from
`ops-astro-t1-draft@60f2009`. Two companion files describe the later ones.
[AUTHORITY.md](AUTHORITY.md) covers the agent-authority, settings and
delegation migrations, and [RUNTIME.md](RUNTIME.md) covers the proposal, gate,
decision, budget, lease and attempt migrations, and the model-call ledger and
copy register (`0085_model_calls`), and the pinned instruction files
(`0086_bootstrap_pins`), the budget wait (`0087_budget_wait`), its answers
(`0088_budget_answers`) and the diagnostic trace export (`0089_trace_export`, and `0090_trace_export_horizon`,
which stamps each run event with its writing transaction's id).
Read `ls migrations/` for the current set.

There is no `tasks` table. A task is a record of the built-in `task` record
type in fixed typed slots, and the slots are the acceptance checklist's field
table exactly:

| Field               | Slot                 | Written by                                                     |
| ------------------- | -------------------- | -------------------------------------------------------------- |
| `state`             | `uuid_1`             | `task.start`, `task.complete`, `task.reopen`, `task.set_state` |
| `assignee`          | `uuid_2`             | `task.assign`                                                  |
| `title`             | `txt_4`              | `task.update`                                                  |
| `description`       | unslotted, in `data` | `task.update`                                                  |
| `agent_brief`       | unslotted, in `data` | `task.update` (0076, MP-4-7)                                   |
| `page_link`         | unslotted, in `data` | `task.update` (0079, MP-4-12)                                  |
| `estimated_minutes` | unslotted, in `data` | `task.update` (0080, MP-4-8)                                   |
| `category`          | unslotted, in `data` | `task.set_category` (0084, MP-4-8)                             |
| `agent`             | unslotted, in `data` | `task.assign` (0082, Assign to AI)                             |
| `due`               | `ts_1`               | `task.update`                                                  |
| `priority`          | `num_1`              | `task.update`                                                  |
| `completed_at`      | `ts_2`               | derived on complete, cleared on reopen                         |
| `stage`             | `txt_5`              | `task.set_stage`                                               |
| `impact`            | `num_3`              | `task.set_scores`                                              |
| `confidence`        | `num_4`              | `task.set_scores`                                              |
| `ease`              | `num_5`              | `task.set_scores`                                              |
| `ad_hoc`            | `bool_2`             | `task.set_adhoc`                                               |
| `archived_at`       | unslotted, in `data` | derived on complete, cleared on reopen                         |
| `archived_why`      | unslotted, in `data` | derived on complete, cleared on reopen                         |
| `key`, `source`     | `txt_1`, `txt_2`     | system                                                         |

There is no `status` column and no second coarse field. Whether a task is done
is the machine category of the state record the task points at.

A task made by `task.duplicate` (MP-4-8) records where it came from as a row of
`record_links` with `link_type` `duplicated_from`, from the new task to the old
one. No field of the old task is copied beyond its type: the new task holds
only the title, client and step names the person sent. `task.read` shows the
link's target only to a reader who holds read on the old task.

A task's tags are not a field. The business's vocabulary is `tags` (one name
per business whatever its case, a unique index on the lower-cased name) and
the tags a task carries are rows of `task_tags`, keyed by the task and the
tag (0081, MP-4-11): written by `tag.create`, `task.add_tag` and
`task.remove_tag`, read on `task.read` and by `tag.list`. A tag is never
deleted: `tag.archive` sets `archived_at` and `archived_by_actor_id` together
and `tag.unarchive` clears both (20261206080500, #2209). `tag.list` leaves an
archived tag out and no task takes it; a task carrying it keeps it.

Docs are three tables of the business's own (20261115002300, #2493):
`docs_folders` (a tree; the parent is named by the tenant pair, one name per
parent whatever its case), `docs_pages` (a title, its folder and a Markdown
body as text, with the version number of its newest write) and
`docs_page_versions` (the title and body of every create and update, keyed by
page and number, never changed). Since 20261115104000 (#2514) a folder is
renamed or moved and a page moved between folders: a move locks every folder of
the business in id order before it reads the tree, so no folder lands under
itself.
Since 20261213102200 (#2930) a folder may be a client's own, one per client.
The application deletes no Docs row, but a client removed by hand on the
owner's connection (an erasure request) takes its folder, every folder under
it, their pages and their versions in the same statement: each Docs key
cascades.
Since 20261229110100 (#2934) a page may be a voice pack's: `client_id` and
`voice_pack_id`, both or neither, set at the insert and never changed. It names
its client wherever it is moved, no agent reaches it, and it goes with its pack
or its client, every version with it.

A new task ranks after the last of its siblings: the tasks under its parent,
or for a top-level task the tasks on its board with no parent. Trashed siblings
count, because a trashed task keeps its rank and a restore brings it back, so a
restore does not tie with a task made while it was away (`rankAfterSiblings`,
`packages/core-records/src/tasks/placement.ts`).

Every field carries a write mode, slotted or not. The conformance check names
each field with a null write mode (`every field has a non-null write mode`,
`packages/core-records/src/records/conformance.ts`).

## What the tenancy proofs are

The suites under `tests/tenancy/` each run against a database of their own,
migrated from empty: a copy of the one database the run migrated from empty
(`tests/support/migrated-template.ts`), or migrated by the suite itself where it
asks to be (`fromEmpty`, or `OPS_ASTRO_DB_TEMPLATE=off` for all of them). With `DATABASE_URL` unset they print that nothing ran
instead of showing a green tick, and `scripts/db-conformance.mjs` fails any run
in which a named suite skipped.

| Suite                               | What it holds                                                                                        |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `statement-log.test.ts`             | The reading of SQL the no-DDL law depends on: quoting, dollar quoting, comments.                     |
| `tenancy-conformance.test.ts`       | The catalogue rules and the composite-key linter, every one of them broken on purpose and caught.    |
| `tenancy-wrapper.test.ts`           | The barrier between two businesses on the wrapper itself.                                            |
| `wrapper-mutation.test.ts`          | T04 and T05 as named mutations of the wrapper, on a disposable source copy, beside the restored run. |
| `pooled-crossover.test.ts`          | A→B on one physical backend.                                                                         |
| `migration-prefixes.test.ts`        | Every rule after every migration prefix, with three separated roles.                                 |
| `runtime-statements.test.ts`        | What six real task commands and reads send. It makes no coverage claim.                              |
| `statement-capture-full.test.ts`    | T04 and M03 over every operation in `COMMAND_SURFACE`, a positive call and a refusal each.           |
| `restricted-calls.test.ts`          | I06 and M02 at the full schema: every table and function called by each restricted role.             |
| `restricted-calls-prefixes.test.ts` | The same calls at every migration prefix, through `proveEachPrefix`; part 1 of 4 (`-2` to `-4`).     |
| `production-lookup.test.ts`         | I14 on the shipped `lockTask`: the tenant predicate and the forced policy, each removed.             |

`statement-capture-full.test.ts` reads its operation list from the registry, so
an operation added without a case fails. Each call runs on a logged `max: 1`
runtime connection and must be one transaction. Its first statement sets the
business locally, and it must carry no session-wide setting, no DDL, an audit
row, and the work savepoint released on success or rolled back on refusal
(`statement-capture-cases.ts` is its harness, not a suite). The runtime
connection sends one statement outside a transaction: the `postgres` driver's
per-connection lookup of array types in `pg_type` (`fetch_types`), which the
suite asserts exactly (`DRIVER_TYPE_LOOKUP` in `statement-capture-cases.ts`).
Turning `fetch_types` off in `tenancy/database.ts` would remove it, but nobody
has made that product decision. Every logged connection starts with
`standard_conforming_strings` on, and the wrapper owns the setting: whatever a
connection URL says about it, in any case and with any value or none, every
connection's startup packet carries exactly `standard_conforming_strings=on`
(SOL-FR11B-1, SOL-FR11D-1). A change of it away from `on` that the server
reports, by SET, SET LOCAL, `set_config` or a function body, is recorded as an
opaque entry, so the log cannot be cleared past a point where it would misread
a string (FR11-SCANNER-2, SOL-FR11-2).

The restricted-calls suites call as the application login (inside and outside
the wrapper, own and other tenant), the application group, an outsider,
`ops_astro_worker` and the owner. They assert each answer by SQLSTATE and check
that the table's contents are unchanged after every write. The full-schema
suite runs on the acceptance world, walked through the real application to a
handback, so the other-tenant cases filter rows that exist. The expected grants
are `APPLICATION_GRANTS` in `restricted-calls-cases.ts`, which is a harness,
not a suite. A new table fails both suites until its grant row is added there.
A BEFORE ROW insert trigger answers before row security's WITH CHECK, so a
foreign insert into `delegations` is refused with `check_violation`
(`BEFORE_ROW_REFUSALS`). `handback_reports_append_only` is `security definer`
(migration 0018), but no application role reaches it: the group holds only
`select` and `insert` on `handback_reports`, so the privilege check refuses
`update` and `delete` before the trigger runs. Its only live caller is the owner,
whom it refuses. `model_route_room` (migration 0085, AW-01's fair share) is
the second, and the one read across businesses: a route's ceiling is the
installation's, which a tenant transaction cannot count under row security.
It answers one whole number, 1 when the transaction's own business may hold
one more call on the route and 0 when it may not, with no id and no count; a
provider lookup's unexpired slot counts as a call (migration 20261004040000 replaces it,
keeping its grants and rights);
the business is `app_business_id()`, never an argument, and none is 0. It
runs with `row_security = off`, so an owner that does not bypass row security
is refused rather than answered from one business's rows. PUBLIC and the
application group may not execute it. Only `ops_astro_broker` may, a
`nologin` role that holds nothing else; the group may take it (`SET`) but does
not inherit it, so the broker takes it for the one statement with
`set_config('role', ..., true)` and gives it back. The suites sort that role
into a class of its own (`broker`). `tests/broker/aw-01-broker-fair-share.test.ts`
proves the separation and the grants. `take_lease` (migration 20261004040200, SL11-30) is
the third, and the one way a lease is written. The application group holds no
insert on `leases` and updates only `expires_at`, `state` and `released_at`, so
it can neither rewrite a lease's holder nor forge a lease, and 0111's check
that a reviewed output is its lease holder's work stands on the holder column.
Pickup calls it after its own checks under the locks. It checks again inside, in
`app_business_id()`'s business: the reservation is claimable, the approving
person is the one named, the claimant's authority is live (a person's own write
on the task, or an agent's own delegation for this lease from the approving
person, judged as `EFFECTIVE` judges grants, under the `task` collection
whichever one the caller names, since 20261012052116), and the expiry is within
a lease's lifetime. It computes the fence itself. Since 20261223050500 it asks
all of this twice, before its insert and again after it, because only the insert
waits: a grant, version or delegation that ended during the wait refuses the
claim, and the lease is not written. It runs only at read committed, where the
second look has a snapshot of its own. It holds none of the rows it reads, so
the second look says nothing of a change after it; pickup's own locks do that.
The application role still writes
delegations, grants, gate decisions and actors, so a new lease is only as
trustworthy as those rows; the delegation mint behind this path is the next step. It runs as its own
role, `ops_astro_lease_path` (no login, no bypass, not the owner, and the
application group cannot set it), so row security and the made-up guard judge
its one insert as the application's; its search path is `pg_catalog, pg_temp`, PUBLIC may not execute it, and a call naming
nothing answers null. `tests/db/take-lease-path.test.ts`,
`tests/db/lease-holder-guard.test.ts` and
`tests/db/lease-claims-hold-under-concurrent-writers.test.ts` prove it.

The map read models' four writers (`map_summary_refresh` and its three
triggers, WF-1) follow the same pattern (migration 20261006181500): they belong
to `ops_astro_map_path` (no login, no bypass, not the owner), which reads what
they count and writes `map_summaries` and `map_frontier` under row security, so
the made-up guard judges a map edit on staging as the application's.
`tests/db/click-through-seed-map.test.ts` proves it.

`ops_astro_occurrence` (migration 0097, AW-01 J) follows the same pattern
without a function: it holds `insert` on `planned_runs`, `select` on a task's
`business_id`, `id` and `revision` (for 0032's trigger), the columns of
`live_changes` that 0035's trigger upserts as the inserting role (insert of the
task's key, update of the stamp, a read of both; no delete) and execute on
`app_business_id()`, and nothing else. The worker's occurrence path takes it
for the one insert of an occurrence's run; the trigger
`planned_runs_occurrence_origin` refuses an origin written by any other role
and any later change to one, and the definer
`planned_runs_origin_is_approved` (20261012052116) refuses a run whose origin
occurrence is not `approved` or whose definition is not the one that
occurrence's activation runs. The suites sort it into a class of its own
(`occurrence`), and the column-grant contract names each of its column grants.

`ops_astro_trace` (migration 20261018222300, #1708) is the M5 trace export's
role: no login, no bypass, under row security like the application. It reads
the run-event columns a span is made of (never `task_id`, `attempt_id` or
`actor_id`), the lease and model-call columns the call counts read, and the
trace copies it registers; it writes its own cursor, gaps and retention record
and a run's trace copy, and nothing else. Its login, `ops_astro_trace_login`
(`scripts/ops/staging-logins.ts`), is a member of it alone and takes it in each
transaction (`apps/trace-export/main.ts`). The suites sort it into a class of
its own (`trace`), and `tests/db/trace-export-login.test.ts` proves what it
reads and refuses.

`ops_astro_sign_in` (migration 20261208230000, #2717) is the sign-in's role:
no login, no bypass. It may run `ops.sign_in_businesses(provider, subject)`,
which answers the ids of the businesses where that subject has a login row
and nothing else, and it may insert and read the session id of
`ops.ended_provider_sessions`, to end a half-made sign-in. It reads no table.
The function and `public.login_address_held_elsewhere(address)`, which tells
the commands that make logins (#2718) whether an address is a pending
invitation or a live login's confirmed email in another business, belong to
`ops_astro_sign_in_owner`: no login, holds no role, and may select only the
columns those two read. Each pins `search_path = pg_catalog, pg_temp` and runs
with row security off, so a temporary table cannot stand in for a real one.
The sign-in login, `ops_astro_sign_in_login` (`scripts/ops/staging-logins.ts`,
`DATABASE_SIGN_IN_URL`), is a member of the role alone and takes it by name in
each transaction (`identity/sign-in.ts`). No API role may be a member of
either, directly or through a role between: the migration stops before any
grant if one is (`tests/tenancy/sign-in-identities-refuse-api-members.test.ts`).
The suites sort the two into classes
of their own (`sign-in`, `sign-in owner`), and
`tests/tenancy/sign-in-definers.test.ts` proves who may call each and the
owner's exact grants.

`scripts/ops/duplicate-logins.sql` is the owner's check for the data error the
sign-in refuses: each provider subject, and each confirmed email of a live
login, held in more than one business, with the business keys. Run before
every release; an empty answer is the pass.

New duplicates are refused where logins are made (#1999 D3,
`core-commands/src/commands/login-address.ts`): an invitation's create, resend
and accept, a client login's create and resend, and the agent login tool's
provider user, each take the address's own advisory lock
(`login-address:<address>`, exclusive, one key across every business) before
their rows and then ask `public.login_address_held_elsewhere`, refusing
`LOGIN_HELD_ELSEWHERE`. The key folds the address as that lookup does, with
the database's own `lower(btrim())`, so two spellings the lookup treats as one
address take one key; JavaScript's `trim().toLowerCase()` folds some of them
apart, such as a final capital sigma or a dotted capital I. An act that makes
or extends a hold keeps the lock to commit. Which rollback lets it go earlier
depends on where the act took it:

- Create and resend take it inside the envelope's `command_work` savepoint. A
  refusal rolls that savepoint back and lets the lock go before the
  transaction ends, having made no hold. One refused `LOGIN_HELD_ELSEWHERE`
  instead undoes its writes to a savepoint of its own and keeps its locks to
  commit, the address's and the limiters' alike, so its refused audit event is
  written under the person's limiter lock that counts it.
- The accept takes it before its `accept_seat` savepoint exists, so a
  held-elsewhere refusal or a seat rolled back keeps it until the transaction
  ends.
- The agent login tool's provider phase keeps it until its enclosing
  transaction ends.

A provision the provider answers `taken` is `held`, its `person_logins` row
deactivated in the same transaction, so the business holds the address no
longer. Agent addresses are not yet asked at the invitation (#2758); the
provider refuses them at provisioning.

At every migration prefix, every tenant table holds an owner-written row per
business before the calls, so cross-tenant reads are asked of rows that exist
(the header of `restricted-calls-prefixes.suite.ts`, and its
`answers every caller as the contract says after <version>`). At the full
schema, the suite seeds `person_identifiers`, `person_merges`, `record_links`
and the three `inbox_` tables itself. The suite counts the own-tenant insert
positive control (TC:108) per table: one insert through the production wrapper on each tenant table the
application may insert into, each `rows 1`, and each rolled back
(`restricted-calls.test.ts`,
`admits an own-business insert on every table the application inserts into`).

I14's predicate-removed runs load `lockTask` and the command path from a
disposable copy of `packages/core-records/src` and `packages/core-runtime/src`
under the ignored `.local/mutants/`, with the one `TENANT_PREDICATE` line
replaced (`tests/support/source-mutant.ts`). The shipped module has no setter,
and the replacement must match exactly once or the load fails.

### The pooled crossover

The wrapper suite drives a handle itself, which is not the pooled failure. In
the pooled failure, A's operation finishes, the pool hands the same backend to
B, and something A left on the session is still there. Asking inside B's
transaction cannot answer it, because B's own `SET LOCAL` overwrites whatever
was left before B can read it.

So `pooled-crossover.test.ts` runs two real `task.create` commands over one
pool of size 1, records `pg_backend_pid()` at every step and asserts a single
backend, and reads the connection between the transactions through
`connectObserved`. That factory is the only supported way onto a pooled
connection outside the wrapper, and it exists for this proof. `connect`, which
the application gets, has no such way in.

With the wrapper's `set_config` `is_local` argument temporarily `false`, the
mutation showed three things. The setting survives A's commit, a no-setting read
on the reused backend returns A's rows, and the setting is still A's after a
rollback. It did not show B reading A's row, because B's own setup overwrites
the session-wide value first. That case passes under the leak, so the proof
does not rest on it.

### Catalogue platform baseline

The catalogue-state check supports PostgreSQL 17. Its fixed withheld relation
list comes from PostgreSQL's initdb, system views and information schema,
independently of mutable `pg_init_privs`. It allows only the named public
metadata columns of `pg_subscription`, never `subconninfo`. Outside views and
rules over withheld sources also refuse; pinned initdb references are read
from the PG17 rewrite tree because `pg_depend` can omit them. That fallback
conservatively includes every subscription column. Only 37 named built-in views
remain trusted relays, with complete reviewed definition hashes, the bootstrap
owner (PG17 role OID 10), exact security options and a single enabled SELECT
`_RETURN` rule. Added write rules or changed metadata remove that trust. A new
view in a system schema gets no exemption.

Large-object compatibility must be off, without a migrator/database override
masking the server setting or API authority to enable it. The three statistics
views must retain their complete reviewed definition hashes and security
barriers. Those definitions match stock PostgreSQL 17.10, Supabase 17.6 and
the authorised production 17.11 catalogue read. A missing baseline object or
another major version refuses. Future definition changes need a reviewed
successor under the check-replacement process tracked in #3019; applied
migrations are immutable.

The deploy inventory records version, settings source, parameter ACLs, stored
role/database overrides and statistics definition hashes without reading
application or secret values. These checks make no repairs and do not monitor
later privileged DDL. Routine file/connection capabilities are maintained in
the separate routine-policy check's single capability list.

### The migration prefixes

Running the conformance set only against the end state misses real states.
Every installation passes through the state after `0001`, and an install
last upgraded at an older head stands in one of them. A run of the runner
cannot stop between two files, because it commits them together. So
`tests/support/prefix-harness.ts` applies the
migrations one at a time and, after each, runs the tenancy catalogue, the
composite-key linter and the default-deny set in
`packages/core-records/src/tenancy/privileges.ts`.

Three roles, separated: the owner builds, `ops_astro_app` is granted what the
migrations grant it, and a third login that is a member of nothing stands for
every other role the cluster will ever have. It connects, so its refusals are
the server's.

Default deny is nothing granted to `PUBLIC`, nothing reachable by a role
outside the group, no `CREATE` on any schema, no `TRUNCATE` for the application
role, and no superuser or `bypassrls`. `TRUNCATE` is on the list because row
security does not filter it: a role holding it empties every tenant's rows
without consulting a policy. There is also no `TEMPORARY` on the database for
`PUBLIC`, the group or any login (`defaultDenyConformance`). PostgreSQL grants
it to `PUBLIC` on every new database, and a temporary table outlives the
transaction on a pooled backend, where the next tenant's unqualified `records`
finds it before `public.records`, with no row security. So
`createEmptyDatabase` (`tests/support/fresh-database.ts`), which makes each
test database, and `scripts/local/db-up.sh` revoke it where they make the
database (`tests/tenancy/temporary-tables.test.ts`). Since migration
0031 the migrations revoke it too, on the current database, from `PUBLIC`, the
group and every login in it, and since 20261012052116 from every role that
holds the group through another role, so a database made before that revoke
loses it when it is migrated (`migrations/0031_upgrade_guards.sql`;
`tests/runtime/upgrade-guards.test.ts`;
`tests/runtime/temporary-revoked-from-indirect-application-members.test.ts`). A backend that had
already made a temporary table keeps it until it disconnects, so restart the
API after migrating. The harness also
names the schemas it found, so
"is storage denied?" gets a catalogue answer. This tree has `ops` and `public`
and no `storage` schema, which is an absence, not a denial.

A new migration extends the proof by itself. The harness reads the prefixes
from `migrations/`, with no list here, in the suite or in a manifest. Add a
`migrations/<UTC timestamp>_*.sql` (see "What the schema is") and it is covered.

## API-exposed comments

The exposed-comment check pins each reviewed comment to its catalogue object
address and exact text. New comments, changed approved comments, comments on
another overload and copied text on another object refuse. Removing a comment
passes. The baseline contains the public schema description and the seven
link view/function descriptions in `20261210013841_live_record_links.sql`.

Its scope includes `public`, `graphql_public`, the stored PostgREST settings
`pgrst.db_schemas`, its singular alias `pgrst.db_schema` and
`pgrst.db_extra_search_path` for the database, authenticator and API roles,
and API search paths used by GraphQL. Quoted identifiers and `$user` schemas
are resolved before checking. A declaration holding any non-ASCII or control
character refuses, because PostgREST strips Unicode whitespace that SQL
keeps. The guard reads catalogues as the migrating role, changes no
comments and never prints comment contents in a refusal.

A new API comment needs a reviewed successor to the exact-object baseline.
Applied migrations remain immutable. The check-replacement work in #3019
must provide the replay transition before such a baseline expansion lands;
until then a new comment refuses. Keeping comments in code review also avoids
turning introspection into a path for private information.

The deploy inventory must confirm that dashboard-only PostgREST exposed
schemas and extra search path (`db-schemas`, `db-extra-search-path`) agree
with the database declarations; SQL cannot observe that external
configuration. SQL catalogue visibility is broader than HTTP OpenAPI or
GraphQL visibility. Defaults, enum labels, object names and shared role
comments remain tracked in #3111. This guard does not claim to close those
channels or prevent later privileged DDL. The Data API stays enabled.

## What a write is checked against

Two rules, both in `packages/core-commands/src/commands/prepare.ts`. A rule held
in one handler is a rule the next handler forgets.

**The target is locked before its revision is compared.** A targeted write reads
its record `for update` and only then compares `expectedRevision`. Without the
lock, two writes presenting the same revision each read the record as it stood
before the other's uncommitted write, and both passed the comparison. The second
then restored what the first had replaced and still told its caller `applied`.
With the lock, the second waits, re-reads the committed revision and is refused
`VERSION_STALE`. A declaration with `targetLock: 'runtime'` (`task.propose`) is
the one exception. `prepareCommand` only reads that task, because the runtime
takes its own locks in its own order, and the handler compares the revision once
it holds them.

**The authority target comes from the declaration, not the body.** Each
declaration's `authorisedOn` names it (`CommandDeclaration` in
`core-wire/src/surface.ts`). `record` is checked against the task named in
`recordId`. That is every command with `targetsExistingRecord`, plus
`task.cancel` and `task.restart`, which name their task without writing it.
`target` is checked at the scope of the grant or delegation being revoked
(`grant.revoke`, `delegation.revoke`; `SCOPE_OF.target` in `prepare.ts`). `claim`
is checked against the task that the body's reservation or lease belongs to
(`task.pickup`, `task.handback`, `task.heartbeat`; `SCOPE_OF.claim`). Every other
command is checked against the business, whatever identifiers its body carries.
Reads declare it too. `task.read` is `record`. It asks about the task once
`reads/dispatch.ts` resolves it, and about the business when it does not. Every
other read is `business`. The read path decides from its catalogue row, and
`tests/commands/read-authorised-on.test.ts` holds the declaration to it.
Deriving the scope from `request.recordId` instead let a record-scoped grant
turn a refused `task.create` into an accepted one by naming the record it did
hold. An untargeted command that carries an identifier it has no use for is
now refused `COMMAND_BODY_INVALID` naming the field (`refuseIrrelevantTarget`).
If the server silently dropped the identifier, the caller would believe it had
been honoured.

### A setting is checked against its revision

`business_settings` is not a record, so `prepare.ts` does not reach it, but the
same rule applies. Migration `0020_business_settings_revision.sql` gives the
table `revision integer not null default 1` with a check that it is at least 1.
The default upgrades an installation that already had settings. Every existing
row starts at 1, so no reader ever meets a null revision.

The revision moves in one place. `writeBusinessSetting`
(`packages/core-records/src/records/business-settings.ts`) reads the row
`for update`, compares the caller's `expectedRevision` when one is sent, and
then writes the value and `revision = revision + 1` in one statement, so the
row never holds a new value at an old revision. A mismatch is refused
`VERSION_STALE` naming `revision=<current>`, and the value is left as it was.
Both settings commands write through it (`commands/settings-write.ts`), so
every command write moves the revision by exactly one, and `settings.read`
hands the current number back.

There is no trigger, unlike `records.revision`. The migration's header says
why: a trigger would bump the revision for every writer of the table, fixtures
and migrations included. So a statement that updates `business_settings`
without going through `writeBusinessSetting` leaves the revision where it was.
On this head nothing in `packages/` does. [AUTHORITY.md](AUTHORITY.md#business-settings)
has the interface and the tests.

## The reads

Nine reads are declared in `COMMAND_SURFACE` with `kind: 'read'` and served by
`packages/core-commands/src/reads/`. Four of them are this file's:

- `task.read { recordId }` → the task, its state, its assignee and its history
- `task.board { board }` → the tasks on a board that the caller's grants
  reach, and, for a collection-wide reader only, `withheld`, how many others
  there are; `null` is the unboarded
  ones, which is where a task created without a board lives
- `person.list {}` → the people with an active membership, which is the set
  `task.assign` will accept
- `tag.list {}` → the business's tag vocabulary, by name (MP-4-11), for a
  reader of the business's tasks
- `task.todos {}` → the reader's own open tasks on any board, with their tags
  and the client messages owed a reply (MP-7-1), for a reader of the
  business's tasks; `{ person }` a teammate's, `{ client }`
  every one under that client (MP-7-2), under the same key
- `task.unread {}` → the tasks the reader made, is assigned to, wrote in or was
  mentioned in, that they can read now and where something waits (#4058): others'
  messages after their own marker (`task_read_marks`, 20261229100000, one time for
  team notes and one for messages to the client, moved forward only, by that
  person's `task.mark_read`) and their open mentions. Without a marker, messages
  written since `businesses.task_unread_since` count. Staff only; a client's
  person and an agent's key are answered `NOT_FOUND`
- `team.list {}` → the staff with an active membership and each one's
  availability (`person_availability`, 0066, set only by that person), for the
  Team panel; a client of the business is answered `NOT_FOUND`
- `chat.conversations {}` → the reader's own team conversations, direct
  (C71-D) and group (C71-G), each with its kind, a group's name, its current
  members and its unread, derived from the reader's own marker
  (`team_conversation_members.last_read_at`, 20261006074341, set only by that person);
  the reader's member row is the query's filter, so nobody else's is listed.
  To a member who has left or been removed, a group shows no name and no
  members: nothing of it changed after they left. Each carries when the
  reader's own current membership began (`joined_at`, never another member's),
  null to one who has left, so a group rejoined reads later
- `chat.messages { conversationId }` → one of the reader's conversations'
  messages: `task_comment` records with audience `direct` or `group`, anchored
  by their `conversation` field, written while the reader was a member (from
  `joined_at` to `left_at`; a re-added member's window starts again at the new
  join); any other is `NOT_FOUND`

The other six, `task.queue`, `task.ledger`, `preset.plan`, `settings.read`,
`session.capabilities` and `access.read` (Settings ▸ Access, C32, under
`access:manage`), are listed with their answers under "Reads" in
[API.md](API.md#reads).

On the person prefix a read carries no `operation_id` and no
`expected_revision`: there is nothing to replay and nothing to be stale
against. On the agent prefix every call, reads included, carries an
`operation_id`, because the agent envelope refuses a call without one
(`runAgentCommand` in `packages/core-commands/src/commands/agent-envelope.ts`).
A person's read runs through `withSession` and the
same `checkAuthority` the commands use, in the same transaction, so a revoked
grant bites on the next read. A denied read is `SCOPE_NOT_GRANTED` and never an
empty list.

An external party reads through the same path with no membership. Its share is
an ordinary `grants` row at `scope_kind = 'record'`, so it needed no migration,
and `task.read` answers it `sharedTask` rather than the task
([AUTHORITY.md, "The external party"](AUTHORITY.md#the-external-party-r4)).

## The seed

`scripts/local-seed.mjs` creates businesses `alpha` and `bravo`, the
synthetic identities listed in [Signing in](README.md#signing-in), their `logins` on provider `supabase`,
memberships and grants. It also installs each business's task spine and
business settings, enrols one agent login per business with a budget cap
(recorded in `.local/synthetic-agents.json`), and creates `.local/gate.env` and
`.local/delegation.env` once, reading them back on every later run. It is
idempotent by lookup: a second run finds every row and inserts none. One
exception brings an earlier install forward: on a business whose task type
already exists, the installer sets `title` and `state` to their declared
visibility class (`shared`, I09) where they differ, so a reseed shows a client
those two fields on a business installed before 035967b (`reconcileVisibility`,
`tasks/install.ts`). It changes no other field row and no record.
`tests/tasks/install-visibility-upgrade.test.ts` pins that a second run writes
nothing by `xmin` and `ctid`, because `field_defs` has no revision column and a
same-transaction update leaves `xmin` unchanged.

It never seeds a task. Nobody would have created a seeded task, and it would
make every acceptance case pass without the product working.

Two identities carry negative cases:

- `noah@alpha.local` is a real member of A with no grants, for "an
  authenticated member without task collection scope" (N2).
- `orphan@alpha.local` is a verified login with no mapping and no membership,
  for `AUTH_NO_MEMBERSHIP` (N2's second half).

The seed enrols one external party (R4). It adds an entry with
`role: 'external'` to `.local/synthetic-users.json`, creates its GoTrue user,
and gives it a login and an acting identity with no membership and no business
grant (`scripts/local-seed.mjs`, `ensureExternalEntry` and `seedAgentUser`).
It shares a task with it only when rerun with `LOCAL_SEED_SHARE_TASK` naming a
task by key or id, through `shareRecord` under the admin's own `share` grant
(`shareWithExternal`). The tests make their own external party with
`tests/acceptance/world.ts`'s `enrolExternal`.

**Carry the existing external entry and agents file before seeding against a
shared GoTrue.** The seed sets the password of a GoTrue user it finds already
there, the agents' and the external party's, to the one its file holds
(`seedAgentUser`), so the credential it writes signs in. When
`.local/synthetic-users.json` has no `role: 'external'` entry, or
`.local/synthetic-agents.json` is absent, it writes new passwords
(`ensureExternalEntry`, `readAgents`). Against a GoTrue that other checkouts
also use, that resets those passwords for all of them. Copy the existing entry
and file in first.

Before it reads or writes anything, the seed refuses a `GOTRUE_URL` that is
neither https nor this machine, since the admin API's key goes with every call.
Once the admin connection's database is admitted as made-up, it refuses a
`DATABASE_URL` that does not reach that same database: the admin connection
holds a lock under a random key, and the application connection must see it
in `pg_locks` for its own database.

Identity comes from `.local/synthetic-users.json`, which `auth:seed`
(`scripts/local/auth-seed.mjs`) writes because the GoTrue subjects are its to
mint. Until that file exists the seed writes a placeholder with random subjects
and says on every run that those identities cannot sign in.

## Second factors (0049, C59)

`second_factors` records that a person has a second factor at the sign-in
provider, which one (the provider's factor id, a bounded identifier, never a
secret) and where it stands: `unverified` from enrolment until the first code
completes it, `verified`, then `removed` when it is replaced or taken away.
The factor is a sign-in login's, so each live row names the login that holds
it by its subject's digest (`subject_digest`, 20261114122500), and a person
has one live factor per login (`second_factors_one_live`); every read and
change of a row names that login. The upgrade gave each live row a login on
evidence (the one subject that verified it, else the person's one login) and
ended any it could not, held removed for each candidate login. The
application may select, insert and update; nothing deletes a row, so a
person's factor history stays readable. The authenticator secret and the codes a person types are
never written here. Whether a person has a verified factor is mirrored onto
`people.second_factor_verified` by the same writers in the same transaction
(`identity/second-factor.ts`), so login resolution reads it inside the one
query it already makes and refuses a sign-in without the second factor. It
reads the column through the row's json, so on a database from before 0049,
which has no such column, the answer is no factor. The same writers record
the verification and the removal by subject for every business (0064, below).

## Privacy incidents (0050, C55)

`privacy_incidents` holds the breach runbook's day-0 record: what happened,
when it was found (`found_at`, day 0), who found it, which clients and people
(`affected`), and the kinds of information from a closed list of seven. The
assessment limit is derived from `found_at` where the row is read, so no stored
date can drift from it. Status is `open` or `closed`. The application may
select, insert and update; nothing deletes a row. The table is tenancy-keyed
with the restrictive policy like every business table, and it is not a
`records` row, so no share, search or export reaches it. The audit chain and
the operation register hold a digest and the new row's id, never the words.

## Security alert log (0069, C55)

`ops.security_alert_log` holds each alert S0-2's forwarder raised, by its kind
and the database's time alone: no sink id, scope, business, client, person,
secret or record content. The forwarder writes it in the statement that keeps
the alert in `ops.api_alerts` (0048), so a pass that fails writes neither and
an alert kept already is not written twice; the send that deletes the
`ops.api_alerts` row leaves the log alone. The log keeps ninety days (owner,
#1435): each forwarder pass deletes older rows, judging age by
`clock_timestamp()` after it holds the forwarder lock (20261114112100). The
forwarder may insert the kind column, select `kind` and `at` and delete,
nothing else: it reads the kind to limit the sign-in page's own alert
(20261223070000).
A row policy limits its deletes to rows older than ninety days by
`clock_timestamp()`, even with no age filter in the request
(20261210114810). The table owner retains migration and administration access.
The application group may select `kind` and `at` only, and
changes nothing; it still holds nothing on `ops.api_alerts`. The table belongs
to no business, so the operations view reads it only for the business that
operates the installation (`ops.installation.operator_business_id`), newest
first, at most 50 (`operations/security-alerts.ts`).

## The last tested restore (0070, C55)

`ops.last_tested_restore` holds one row, the date of the last successful
tested restore, and nothing else: no business, person, archive, path or key.
It is installation state, like `ops.operating_business` (0045). The restore
drill writes it on a pass the backup store took, and only then
(`scripts/ops/drill-acts.mjs`), as `ops_astro_restore_drill`: a role no one
logs in as, which runs `ops.record_tested_restore()` and holds nothing else.
That function is a security definer with its search path pinned, takes no
argument and stamps the database's own time, never moving it back, so the
drill cannot name a date. The drill takes the role by name on the owner's
connection (`scripts/ops/tested-restore.ts`), as the business lookup takes
0046's. Where the owner's login is not a superuser (hosted Supabase holds
both with ADMIN OPTION alone), 20261005063514 grants it each of the two with
SET and without INHERIT: it may take them by name and holds nothing of
theirs otherwise. The application may select the row and nothing more;
PUBLIC holds nothing on the table or the function. `operations.read` serves it as
`lastTestedRestore` ([API.md](API.md)).

## Legal documents (0051, C81)

`legal_document_versions` holds every version of a business's legal documents:
the document, its `major.minor` label (one per document), the words, and
`body_digest`, the SHA-256 of the words, set by the database on insert. The
approval (`approved_at`, by whom, and the digest approved, which must equal
`body_digest`) and the publication are each set once. A guard refuses any
change to the drafted columns, and any change or clearing of an approval or a
publication once set, so a published version's bytes never change in place.
The application may select, insert and update; nothing deletes a row. The
table is tenancy-keyed with the restrictive policy. The audit chain and the
operation register hold a digest and the version's id, never the words.

## Clients (0055, C32)

`clients` holds one row per client of the business: its `name` (1 to 200
characters, trimmed, one per business in any letter case, `clients_one_name`)
and who made it and when. It is the party a party-scoped grant names in
`grants.scope_id` and a task names in its `client` link (`records.uuid_7`).
Neither carries a foreign key to it, so `access.grant` and `task.set_party`
check a client is of this business before writing its id. The application may
select and insert; nothing deletes a row. Tenancy-keyed with the restrictive
policy.

C60 (20261003000423) adds the client's privacy settings, each off for a new
client: `model_egress` with `model_providers` (on only with a provider named,
`clients_egress_names_providers`), `handles_health` (which keeps model egress
off, `clients_health_keeps_egress_off`) and `no_agent_edits`. The application
may update those four columns alone, by `client.set_privacy`.
`client_model_requests` keeps each written request for model use: who asked,
when, the link to the request, the providers and the outcome (`applied` or the
refusal's code), with who recorded it. Select and insert only; written once.
Tenancy-keyed with the restrictive policy.

### A client's record (20261208100000, #2642)

Each client has a `records` row of the business's `client` type (origin
`preset`) sharing the client's id; the `clients` row stays the anchor that
grants, privacy and archive name. `client_record_type(business)` installs the
type and its seventeen `field_defs` once (trading name, legal name, ABN,
industry, address, website, phone, billing email, type, package, client since,
onboarded, owner, tier, lifecycle, source, monthly value), each a generic write
with no slot, so every value lives in `records.data`; since 20261210164800
each field's definition carries its kind, place and tracked mark, which
`packages/core-records/src/clients/client-fields.ts` still holds for the
client record to draw. The trigger `clients_record_made` makes the record in
the transaction that makes the client, and the migration made one for every
client before it. `record_field_changes` keeps one row per field a
`record.update` changed, of a client's record or (#2644) a contact's person
record: the old and new value (null for unset), the record's
revision, the actor and the operation, joining the applied audit event that
names the same record and operation (the audit chain keeps names only). Select
and insert only; written once. Its key to the record cascades (20261209085323,
#2681), so the privacy runbook's record erasure takes the field history with
the record; the application still never deletes a row itself.
Tenancy-keyed with the restrictive policy. The
applied audit event itself names the changed fields in `field_changes`
(`{ version: 1, keys }`, in the hashed chain): the migration adds
`record.update` to `audit_events_field_changes_supported`'s commands, as
`FIELD_WRITES` lists it.

A service the business sells (#2646, migration `20261208180000_service_type`)
is a `records` row of the `agency` preset's `service` type (origin `preset`,
one `field_defs` row,
`name`, in `data` with no slot), its name once per business in any letter
case, checked under a lock on the type's row. A client takes a service by a
`record_links` row of link type `service` from the client's record to the
service's; removing it deletes that row, so `record_links_only_contact_ends`
holds as it was. The type is the preset's, as the client type is, never the
task spine's: the migration writes it for each business that has the client
type, and any other business gets it with the first service it makes
(`createService`); a business that keeps no clients has none.

A client tag (#2928) is a `records` row of the `agency` preset's `client_tag`
type (origin `preset`, one `field_defs` row, `name`, in `data` with no slot),
its name once per business in any letter case, found or made under a lock on
the type's row. A client carries a tag by a `record_links` row of link type
`tag` from the client's record to the tag's; removing it deletes that row. A
business gets the type with its first client tag (`addClientTagNamed`), so
there is no migration. Client tags are not task tags: the task tag list is the
`tags` table (0081), and neither is read for the other. Rename retains the
record id and increments its revision. Delete removes all assignments and
sets the trash timestamp, deleting actor and batch id together, also incrementing
the revision. Name creation and management
share the type row lock. Link and unlink hold the live tag row `FOR SHARE`;
delete holds it `FOR UPDATE`, so a late link rechecks `deleted_at` after waiting.
Management locks type then tag, never clients; assignments lock client first.

#2643 (20261208234500) adds a record's external identifiers.
`record_external_ids` keeps an outside system's id for a record, source
system plus source id (CS-12.30, RC-16): today only `xero`, a client's Xero
ContactID, a lower-cased GUID. One per record per system (the primary key),
and one source id to one record of a business per system
(`record_external_ids_source_key`); another business may hold the same id.
`verified_at` stays null until the Xero connection can check the contact's
name (#589). Written only by `record.set_external_id`, under the client row's
lock and, to set one, the source id's own key. `record_external_id_changes`
keeps each set, replace and clear with its old and new id, the operation (its
`operationId` exactly as sent, text, as `record_field_changes` keeps it), who
and when; keyed by business then id; select and insert only, written once.
Both tenancy-keyed with the restrictive policy.

A client's brand voice answers (#2715, migration
`20261208235500_brand_voice_record`) are a `records` row of the `agency`
preset's `brand_voice` type (origin `preset`) per questionnaire release the
client answered on, each joined to the client's record by a `record_links` row
of link type `brand_voice`; the links never end. The record whose release
stands latest in the release registry is the client's current one; an upgrade
(`questionnaire.upgrade`) adds the next and leaves the earlier records as they
were, read only. The type has one
`field_defs` row per question code of each release a business's clients answer on (value type
`json`, `{ main, followup, note }`) and `questionnaire_version` (`text`), each
with no slot, write mode `operation` and owned by `questionnaire.answer`, so
`record.update` writes none of them. Metadata rows only (ADR 0030): no table,
column or policy is added. The migration writes the type for each business that
has the client type; any other business gets the same rows with its first
answer, and a later release's fields come with a client's first record of it
(`installBrandVoiceType`). Every answer locks the client row first, so
first answers at once make one record and one link. Each changed answer is a
`record_field_changes` row: old and new value, revision, actor and operation.

A submitted brand voice questionnaire (#2716, migration
`20261209002000_questionnaire_submissions`) is one `questionnaire_submissions`
row per submit: the client, the questionnaire version, a snapshot of the
answers as they stood (`answers`, an object keyed by question code), the brand
voice record's revision at that moment (`record_revision`), who submitted
(`submitted_by_actor_id`), the operation and `submitted_at` (the insert's own
instant). `questionnaire.submit` writes it under the client row's lock, the one
every answer takes first, so an answer is wholly in the snapshot or wholly
after it. Submitting again adds a row, and the table keeps one row per person
and operation (`questionnaire_submissions_operation_key`). The application role
holds `select` and `insert` only, so a submission is never changed or removed;
the table carries the tenancy policy and composite keys to its business, client
and actor. A second key ties it to the client's record and cascades
(`questionnaire_submissions_client_record_fkey`, 20261210133305, #2842), so the
privacy runbook's erasure of a client record takes the client's submissions of
either form with it, as its brand voice and website onboarding records take
their answer history; the application
still never deletes a submission itself. The key is validated as added unless an
erasure before it left a submission behind, which leaves it unvalidated, still
checked on new rows and still cascading, and deletes nothing. A submission no
client-record delete takes (a client record kept for its Xero contact, or one an
earlier erasure left) goes by the runbook's one statement on the owner's
connection; the application role never holds a delete on submissions.

A published brand voice pack (#2739, migration `20261229105000_brand_voice_packs`)
is one `brand_voice_packs` row per client, questionnaire version and round
(`brand_voice_packs_round_key`): the submission it was made from, the
fingerprint of its answers and files, the thirteen parts, the sixteen samples,
who published it and when. The submission's key carries the client, so a pack
cannot name another client's. The application role holds `select` and `insert`
only. Erasing the client's record removes its packs in the same statement, and
removing a submission on the owner's connection removes the packs made from it.
A pack takes its Docs page with it (`docs_pages_voice_pack_fkey`, #2934).

A client's review of its pack (#2740, migration `20261229110200_voice_reviews`) is
rows of `voice_review_verdicts` (one sample's verdict and note) and
`voice_review_feedback` (the overall feedback). A save is a new row, the next
`revision` of what it saves, and the latest stands; the application role holds
`select` and `insert` only. They go with their pack and with the client's record.
So do a refined round asked for (`voice_review_requests`) and a finish
(`voice_review_finishes`, by the client or the team), at most one of each a round
(#4209, migration `20261229110300_voice_review_rounds`). The round that answers a
request names it (`brand_voice_packs.request_id`); a round that names none was not
asked for. A finished pack's portrait is a row of `voice_pack_portraits` each time it
is written, the latest read (#4210, migration `20261229110400_voice_pack_portraits`).

A submission copied from the voice app (`questionnaire.import`, migration
`20261209170303_questionnaire_submission_copied`) is the same row with
`submitted_at` the voice app's own submission time, `copied_from` `voice_app`
and `copied_at` the instant of the copy; a submission made here has both null
(`questionnaire_submissions_copied_pair`). The copy writes the client's answers
as `questionnaire.answer` would, and its unmapped voice app answers as one
`voice_app_unmapped` field of the brand voice type (value type `json`, no slot,
write mode `operation`, owned by `questionnaire.import` alone), installed with
the first copy that has one.

A client's website onboarding answers (migration
`20261210035940_website_onboarding_record`) are kept the same way: a `records`
row of the `agency` preset's `website_onboarding` type joined to the client's
record by a `record_links` row of link type `website_onboarding`, one `field_defs`
row per question code of the website release and `questionnaire_version`, each
owned by `questionnaire.answer` (`installWebsiteType` for a business made after
the migration). The same migration adds `questionnaire_submissions.form`,
`brand_voice` or `website_onboarding` (`questionnaire_submissions_form_known`):
every row before it, and every insert naming none, is a brand voice submission.
A website submit writes a `website_onboarding` row under the same client row
lock.

A client's consent receipts copied from the voice app (migration
`20261210051710_client_voice_consents`) are one `client_voice_consents` row
per voice receipt and client, keyed by its revision in the voice app
(`client_voice_consents_receipt_key`), so copying it again writes nothing:
the notice version, the terms agreed and privacy acknowledged, the AI choice
made there (`allow_external_ai`), when it was accepted and recorded there, the
privacy notice's and terms' versions, sources and digests, and who copied it,
under which operation and when. The voice account's own id is not copied. The
rows are history only: nothing reads `allow_external_ai` as the client's model
use, which stays `clients.model_egress`. The application role holds `select`
and `insert` only; the key to the client cascades, so erasing a client takes
its receipts. The standalone Scaling Roadmap's answers are not a table of
their own: `questionnaire.import` writes them as the client's answers to the
brand voice questionnaire's Scaling Roadmap section.

### A record type's shape (20261210164800)

A field's own properties live on its `field_defs` row. `kind` says how it is
drawn and checked (`text`, `long_text`, `email`, `url`, `phone`, `abn`,
`date`, `number`, `money`, `flag`, `person` or `choice`), one way of showing
its value type and never a second type (`field_defs_kind_matches_value_type`);
null means drawn by the value type, as the task type's fields are. `position`
is its place in its type's layout (null sorts after every placed field, by
label), and `tracked` says the record shows its history (eight live fields per
type at most, held by the conformance set). The origin `business` marks a field
a person added; a preset upgrade never touches one, and one is always generic,
internal, unsearchable and not unique (`field_defs_business_field_is_plain`).
The migration writes the client type's seventeen preset fields their kind,
place and mark on every business that has the type, and
`client_record_type()` writes them for every new one. The free slots have
carried an index since 0009, whatever 20261208100000's header says.
A field's origin never changes (`field_defs_immutable` now names it).
`record_types.shape_revision` starts at 1; each applied shape change raises it,
and the trigger `record_types_shape_revision_steps` lets it rise only by one at a
time, never fall.

`field_choices` holds a choice field's options: a key (never changed, and what
a record stores), a label (unique among the field's live options, ignoring case
and surrounding spaces) and a position. An option is retired, naming who
retired it, never deleted, and keeps labelling the values that hold it; the
retirement is final, and who retired it and when never change
(`field_choices_retirement_is_final`). Its
foreign key names the field and the field's kind (`field_kind`, held to
`choice` by its check), so an option only ever points at a choice field of its own
business, and a field holding options stays a choice. The application holds
`select`, `insert` and `update`. `shape_changes` keeps one row per applied
shape change: the type, the revision it made, the actor, the operation and
every action; `select` and `insert` only, written once. Both tables carry the
restrictive tenancy policy and composite keys to their business.

## Access endings (0056, C58)

`access_endings` holds one row per login of a person whose access was ended
(`access.end`): who ended it and when, and the two provider steps it owed,
each stamped once when done (`sessions_ended_at`, `login_deactivated_at`).
`attempts`, `attempt_started_at` (a retry's 30-second claim) and `last_fault`
(the kind of the last failure, one of five words, never the provider's text)
record the retries. The application may select, insert and update; nothing
deletes a row. Tenancy-keyed with the restrictive policy. The partial index
`access_endings_owed` is what the server's retry looks for. `provider_steps_skipped` (0062) is `shared` where both steps were stamped done without a call because the subject was still live in another business.

## Ended sessions (0057, C58)

`authentication_attempts.session_id` is the provider session a resolved
attempt came in on (null on a refusal, and for a token that names none); a
person's session list reads it through `authentication_attempts_person_sessions`.
`ended_sessions` holds one row per session a person ended: signed out
(`sign_out`), ended from another session (`end_others`) or by a second-factor
change (`factor_change`). Unique on business, person and session. The
application may select and insert; nothing changes or deletes a row.
Tenancy-keyed with the restrictive policy.

## Ended provider sessions (0061, C58)

`ops.ended_provider_sessions` holds the id of every provider session ended
anywhere: each `ended_sessions` row, and the browser's sign-out at
`/api/session/end`, which names no business. Installation-wide, no business,
person or reason: the id alone. Login resolution refuses a token whose session
is here in every business, and a person's session list leaves it out. The
application may insert and read the id column; nothing changes or deletes a
row.

## Other sessions ended by subject (0063, C58)

`ops.ended_subject_sessions` holds one row per "end my other sessions" or
factor change: a SHA-256 digest of the login's subject, the session kept
(null keeps none) and when. Installation-wide, no business, person or
reason. Login resolution refuses a token of that subject whose session is not
the kept one and whose first sign-in is at or before the ending, allowing
the minute the provider's clock may run ahead (`SIGN_IN_CLOCK_SKEW_SECONDS`). The
ending's time is set as its transaction commits (20261004040300: a deferred
constraint trigger, a pinned security definer that only moves the new row's
time later), not when the transaction began. The
application may insert the digest and the kept session and read the three
columns; it changes and deletes nothing, and only that trigger changes a row.

## Second factors by subject (0064, C59)

`ops.second_factor_subjects` holds one row per second factor verified or
removed through any business: a SHA-256 digest of the login's subject, one of
the provider's factor id, and `verified` or `removed`. Installation-wide, no
business, person or reason. Login resolution refuses a sign-in below `aal2`
in every business the login reaches while one of its factors is verified and
not removed; a removed factor is never verified again, so the rows need no
order. Before 0064 the person's mirror alone answers. The application may
insert and read the three columns; nothing changes or deletes a row.

## Second-factor codes by subject (0072, C59)

`ops.second_factor_codes` holds one row when a second-factor code is sent to
the provider through any business, and one when it is answered other than
wrong: a SHA-256 digest of the login's subject, the attempt's random id (the
act's audit event carries it as its `operation_id`), `sent` or `answered`, and
when. Installation-wide, no business, person or reason. The factor routes
refuse `SECOND_FACTOR_LOCKED` while five codes sent in the last fifteen
minutes have no `answered` row, counted under a transaction-scoped lock on the
subject's digest. The application may insert the digest, the attempt and the
state and read the four columns; it changes and deletes nothing. The daily
upkeep job deletes rows recorded more than 24 hours ago, far past the window,
through `ops.expire_second_factor_codes()` (20261002105957): a security
definer with its search path pinned and no argument, run as `ops_astro_upkeep`,
a role no one logs in as that holds execute on it and nothing else. PUBLIC and the
application may not run it.

## Send Email hook messages claimed (20261005190651, C39-T)

`ops.auth_hook_messages` holds one row per login-provider Send Email hook
message that an invitation send took: a SHA-256 digest of the message id.
Installation-wide, no business, person, address or invitation. The send
inserts it in its own transaction, after every check and before its token
and attempt; a second send of the same message, from any business or hook
process, waits on the first's transaction, finds the row and is refused
`REPLAYED`, writing nothing. A refused send claims nothing. Each claim
records when it was made (`claimed_at`, 20261114112200). The application may
insert and read the digest column alone, so it cannot set a claim's time, and
it changes and deletes nothing. A claim older than a day protects nothing,
since the hook's signature check refuses a message more than five minutes
from its timestamp, so the daily upkeep job deletes claims older than 24
hours through `ops.expire_auth_hook_messages()`, a security definer with its
search path pinned and no argument, run as `ops_astro_upkeep`, as the codes
expiry above is.

## Overseas-services register (0052, C81)

`overseas_services` holds one row per outside service that receives personal
information (SP-25): the service, what it receives, where it is stored
(`stored_where`), whether it trains on it, the contract, `to_confirm` and
`in_use`, with who changed it last and when. One row per service in any letter
case (`overseas_services_one_service`). The application may select, insert and
update; nothing deletes a row. Tenancy-keyed with the restrictive policy.

0052 also gives `legal_document_versions` two columns, `register` (the rows in
use as a JSON array) and `register_digest` (SHA-256 over those rows and their
`to_confirm` marks, in order). A privacy-policy version has both, and no other
document has either (`legal_document_versions_register_policy_only`). The
written-once guard now covers them with the rest of the draft.

## Data-class register (0053, C81)

`data_classes` holds one row per class of personal information: the class
(`data_class`), its purpose, its normal disclosures, its retention and its
deletion, each required by a check, with `in_use` and who changed it last and
when. One row per class in any letter case (`data_classes_one_class`). The
application may select, insert and update; nothing deletes a row.
Tenancy-keyed with the restrictive policy.

0053 also gives `legal_document_versions` `data_classes` (the classes in use
as a JSON array) and `data_classes_digest` (SHA-256 over their words, in
order). A privacy-policy version has both, and no other document has either
(`legal_document_versions_data_classes_policy_only`). The written-once guard
covers them with the rest of the draft.

## Agent credentials (0054, API-2)

`agent_credentials` holds one row per agent credential: the fresh agent actor
it is for (`agent_actor_id`, one credential per agent actor), the person and
actor who issued it, its purpose, its scope as `collection:action` keys (1 to
32, never decide, share or manage, by `agent_credentials_scope_shape`), the
SHA-256 of its secret (`credential_hash`), the scheme (`hmac-sha256-v1`) and
the key id, when it was issued and when it expires (after issue), and the
revocation (`revoked_at` with `revoked_by_actor_id`, both or neither). The
secret itself is stored nowhere. A guard keeps every issued column as written
and lets the revocation be set once. An after-insert trigger
(`agent_credentials_held_by_an_agent`, 20261114112200) asks that the agent is
an actor of kind agent and the issuer the person actor of
`issued_by_person_id`, so no person, the issuer included, holds a credential
as its agent, and an actor a credential names keeps that kind and person
(`actors_hold_their_credentials`; a change of an actor's kind or person is
asked only at read committed and refused at any other isolation, where an
older snapshot could miss a credential). The application may select, insert and update; nothing deletes
a row. Tenancy-keyed with the restrictive policy.

## Automations (20261005003850, C33)

`automation_definitions` holds one skill or automation a business keeps (its
kind and name). `definition_versions` holds each release of one: the bytes
pinned by SHA-256 digest and size, the inputs and operations it declares, and
the activation modes it permits, numbered from 1 per definition. A version is
never changed or removed, the owner's update or delete included
(`definition_versions_immutable`). `activations` runs one definition in one
mode (`manual`, `scheduled` every 1 to 10,080 minutes, or `event` on a named
event kind), always pinned to one of that definition's versions, and refuses
a mode its pinned version does not permit (`activations_mode_permitted`, an
after trigger so row security answers another business first; an update that
keeps the mode and the pin is not asked again). `activation_occurrences` holds
each due time or event once (`activation_occurrences_due_once`,
`activation_occurrences_event_once`), with its outcome and a version of its
activation's own definition (`activation_occurrences_version_of_definition`),
and names a run only when it started one, at most one occurrence per run. Nothing here starts a run:
an occurrence is `activation_off` or `no_standing_approval` unless C52-A's
standing approval (below) lets it through as `approved`. The application may
select and insert all four, and update an activation's setting, pin, switch and
revision by column grant; a before-update trigger
(`activations_change_one_step`, 20261114112200) refuses any revision but the
next and stamps `changed_at` itself with the clock read once the row is
locked. Nothing deletes a row. Tenancy-keyed with the
restrictive policy. The records are `packages/core-records/src/automations/`.

## Standing approvals (20261005193201, C52-A)

`standing_approvals` holds each adoption of an exact released version on an
activation (`adopted`, or `rolled_back` for a rollback), its definition, the
version pinned before it, the activation revision it wrote (`sequence`, unique
per activation) and the person who decided it. The version and the previous
one are of the activation's own definition (`standing_approvals_version_fkey`,
`standing_approvals_previous_fkey`). `activations.approval_id` names the
adoption that stands, which must be of the activation's own pin
(`activations_approval_fkey`); a before-update trigger
(`activations_approval_stands`) clears it when the pin, mode, schedule or
event changes or the activation is switched off, unless the same write names
the adoption that wrote this very revision, and refuses any other. A
revocation is its own row (`standing_approval_revocations`, once per
approval), and the approval stays. An occurrence that is `approved` names the
approval it saw (`activation_occurrences_approved_names_approval`, of the same
activation and version), and `occurrence_dispatches` records once per
occurrence what dispatch found under the activation's lock: `started` with its
run (unique per run), or `activation_off`, `approval_revoked` or
`approval_ended`. The application may select and insert the three tables and
update `activations.approval_id` by column grant; nothing changes or deletes an
approval, revocation or dispatch. Tenancy-keyed with the restrictive policy.

## Tripwires and the night round (20261005201200, MP-14-8)

`tripwires` holds each stated check a business runs: what it watches, whether
it is armed or cannot be armed (and why), how often it fired and what the last
firing filed. One that cannot be armed carries no firing history
(`tripwires_unarmed_never_fired`). `night_round_steps` holds each step of a
night round, by the morning it hands over, with where the fact it reports
lives (a section of the page, or a task by its key). Both may name a client of
their own business by foreign key. Every column drawn as words is the
`signal_text` domain, an explicit allow-list of characters refused whole. The
application may only select both; the checks and the round write them (not
built). Tenancy-keyed with the restrictive policy. The records are
`packages/core-records/src/connections/signal.ts`.

## Occurrence intake (20261006092531, C33)

An occurrence may also be `over_activation_rate`, `over_business_rate` or
`over_intake_bound` (`activation_occurrences_outcome_known`): past its
activation's 60 an hour, its business's 600 an hour, or its business's queue
of 1,000 approved events with no dispatch. None names an approval or starts a
run. Each count is read back from these rows under AW-01's durable limit
(`hasRoom`), so there is no counter column. A run over the business's ceiling
of five activation runs in flight writes nothing: its occurrence stays
`approved` with no dispatch, which is how it shows as waiting. When dispatch
starts the run, AW-01 J writes it (`planned_runs.origin_occurrence_id`, 0097) and the dispatch row names it.
The keys 0097 deferred join here: a run's origin occurrence and definition
are rows of its own business (`planned_runs_origin_occurrence_fkey`,
`planned_runs_origin_definition_fkey`), and a dispatch's run is the run its
own occurrence started (`occurrence_dispatches_run_fkey` on business, run and
occurrence). That the origin occurrence was approved is still the code's
check, under the activation lock.

## A conversation's model (20261006205800, CS-7.30)

`conversations.model_id` is the model the conversation runs on, null until
`conversation.set_model` sets it from the models offered it (null is the
deployment's default). It holds 0098's model id shape
(`conversations_model_id_shape`), so a stored choice is always an id a call
row could hold. The exchange asks again whether it is still offered before
any call; the call records the model the answer named (`model_calls.model_id`).
The table's grants already cover it, and the purge keeps it, as it keeps the
title and the page.

`conversations.archived_at` (#2209 C) is when its owner took the thread off
the tab row with `conversation.archive`, null while it is on it;
`conversation.unarchive` clears it. `conversation.list` leaves out a thread
where it is set, and the message, rename, page and model writes refuse one.
Nothing else reads it: the read at its address, the wrap-up and the purge
treat an archived thread as before, and the purge keeps the column.

## A client's site (20261013051839, C80)

`party_sites` holds one row per client whose website a live correction may
change: its repository (`owner/name` in lower case), default branch and
hosting project id, with who changed it, when, and its `revision`.
`party_site_pages` maps each page address of that site to its source file;
the address is the key in a business, so a page names one client, and
several pages may share one file. The repository and the project are each
unique across the installation (`party_sites_repository_key`,
`party_sites_project_key`), so no business binds a site another holds.
`live_corrections`' insert joins the page row of the task's own client,
key-share locked: another client's page, or a page no client holds, stores
nothing (since #1693, one `NOT_FOUND`; see the locate below).

While a correction of the client is open (`locating` to `live`, or
`cancelled` after its decision), no page of
its site is deleted and its providers do not change (`party_site_pages_held`,
`party_sites_held`, each share-locking the corrections first); a page is
never updated (`party_site_pages_fixed`). The application may select and
insert both, delete pages, and update the site's provider columns. One command
writes a client's site, `client.bind_site` (#2316, API.md), through
`bindPartySite`; the business's own site is bound by the operator's step
(`scripts/ops/bind-own-site.ts`). Tenancy-keyed
with the restrictive policy.

## The business's own site (20261018020000, R6 part 1)

The business's own site is its one `party_sites` row with no party, bound to
the business itself (decision R6-S2-20261018). Sites and pages are keyed by
`holder`, kept equal to `coalesce(party_id, business_id)` by a trigger (`party_site_holder`) and a check: the primary key is
`(business_id, holder)` and a page's site key names it. No client takes the
business's identity (`clients_not_the_business`), and no page names it as a
party (`party_site_pages_not_the_business`), so the two holders never meet.

`live_corrections.party_id` is null for a correction on the business's own
site. The insert reads the task's client in its own statement: a task with no
client stores a request only on a page of the business's own site, and a
client's task only on its client's. The grant filter reaches a correction
with no party only through a business-wide grant, so a party-scoped grant,
even one naming the business's identity, reaches none of it. The freeze
functions (`party_site_under_correction`, `party_site_pages_held`) judge
either holder.

## Single-operator Launch (20261018050000, R5)

`business_settings` gains `single_operator_mode` (boolean, off), written only
by `settings.set_single_operator`, which refuses turning it on
(`SINGLE_OPERATOR_REFUSED`) unless the business has exactly one operator: an
active membership in the owner, admin or member role. The migration adds the
row to every business that has settings; `installBusinessSettings` adds it to
a later one. `memberships_end_single_operator` runs after every membership
insert or update: it locks the setting's row for update and turns the mode off
once the business has any number of operators but one (a second, or none), in
the same transaction, moving its revision. It is the one writer of a setting besides `writeBusinessSetting`.

`live_corrections.single_operator_self_approval` marks an approval by the
person who requested the correction. `live_corrections_no_self_approval` now
admits a decision by the requester only on a marked row,
`live_corrections_self_approval_marked` admits the mark only on such an
approval, and `live_corrections_self_approval_kept` sets it only with its
decision, only while the mode is on, and never changes it after.
`live_correction.decide` writes the mark after it share-locks the mode's row,
counts one operator, and, for the business's first such approval, finds
Astra's approving review of the correction's exact version digest
(`ASTRA_REVIEW_MISSING` otherwise): the latest review of that digest counts, so a
later `changes_requested` withdraws an earlier approval.

`live_correction_reviews` holds Astra's review of a correction: the version
digest it read, its verdict (`approve` or `changes_requested`) and the saved
review, recorded by a person with `live_correction.record_review` under
`gate:decide`. It keeps the approval's guard order (#2063): a correction with
no version yet (`locating`, `unlocated`, `superseded`) is refused
`VERSION_NOT_READY`, a decided one `GATE_ALREADY_DECIDED`, a digest other than
the correction's `VERSION_STALE`, and a page the site runner has not checked in
the last 60 seconds `VERSION_UNVERIFIED`, read by `clock_timestamp()` in the
insert itself. A refused review writes nothing. Insert and select only;
tenancy-keyed with the restrictive policy.

## The locate (20261019010000, #1693)

A request names the task, the page as typed and the two words. Its insert
resolves the page on the task's own holder's site only, inside the query: the
exact address, or the address's last path segment in any case (`home` for the
root). Exactly one match stores the row `locating`; none, several, or another
holder's page store nothing and answer one `NOT_FOUND`.

`pre_image_digest`, `base_revision`, `version_id` and `version_digest` (the
pins) are null while `locating`, `unlocated`, or cancelled before a pin, and
set together exactly once, by the site runner, as the row becomes `requested`
(`core-records/src/site/locate.ts`, imported by the runner alone). Their forms
are checked: a 40- or 64-hex commit and `sha256:` digests. `located_at` is
written by the pin or the unlocate; `verified_at` by the pin, then only forward
while `requested`; `locate_code` is set exactly in `unlocated` (a fixed code)
and `superseded` (`CONTENT_DRIFTED`). `next_check_at` (null: due now) and
`check_failures` schedule the runner's checks and move only while `locating`
or `requested`, the time only forward. Rows from before were all pinned at
request, so the migration sets their `located_at` to `created_at`.

An approval lands only while `verified_at` is at most 60 s old by
`clock_timestamp()` in the update that writes it. `locating` counts as open
for the site freeze.

## One correction per accepted plan (20261019120000, #1717)

An agent's request stores `plan_version_id`: the plan version its pickup
serves, read from the lease its delegation was minted with (`leases` to
`reservations.version_id`), never from the request. A person's request leaves
it null. `live_corrections_one_per_plan_idx` holds one row per business and
plan version, so a second request on the same plan, from a later attempt or
at the same moment, stores nothing and is answered the first correction: the
second insert waits on the first's index entry, then reads the stored row.
The column never changes once written (`live_corrections_plan_kept`).

## The review decision (20261115113000, #2014)

`review_decisions` holds a person's approval of a review revision. Its foreign
keys hold the revision, the review, the exact digest and the author person to
the revision row (`review_revisions_digest_key`, `review_revisions_author_key`),
so a decision names only a real revision's own digest and the person who wrote
it, or for whom an agent wrote it. One approval per revision
(`review_decisions_one_approval`); a new revision has none until a person
decides it. `review.decide` locks the review's row, the lock a new revision is
numbered under, and refuses a digest other than the latest revision's
(`VERSION_STALE`). `review_decisions_no_self_approval` admits the author as
decider only on a row carrying `single_operator_self_approval`, and
`review_decisions_self_approval_marked` admits the mark only on such a row. The
trigger `review_decisions_decider_and_mark` refuses a decider whose actor is not
that person's own (an agent never decides) and admits the mark only while
single-operator mode is on and Astra's latest review of this digest approves.
Unlike the live correction, every self-approved revision needs its own review.

`review_astra_reviews` holds Astra's review of a revision, recorded by a person
with `review.record_astra_review` under `gate:decide`, bound by foreign key to
the revision's digest; a digest other than the latest revision's is refused
(`VERSION_STALE`). Both tables are insert and select only, tenancy-keyed with
the restrictive policy.

### Enquiries

`enquiries` (#3342) holds each message a form outside the app sent, one row a
message, on one business and the client it was filed at. Unique on
`(business_id, delivery_id)`, the signed message's own id, so the same message is
one row whichever copy of the app took it. The application may insert and read a
row, never change or remove one: a second message, or an edited one, stands beside
the first. `enquiry_id` comes from the sender's page and is looked up by nothing.
The rows hold what a visitor typed about themselves, so they are personal data.
Their addresses reach the new lead's contact with the source `website_enquiry`,
left `observed`, as an address typed by hand is: it signs nobody in, and a client's login
is offered to a contact only when a person of the team chooses it.

### Forms made in the app

`enquiry_forms` (#4204) holds each form made in the app for a website: its key, its state
(`draft`, `published`, `closed`) and its draft, one `content` with the questions, the privacy
notice, the websites, the other contact and the words of thanks. `enquiry_form_versions` holds a
whole copy for each publish, numbered from 1. The application may insert and read a version, never
change or remove one, so what a website shows changes only by publishing.

A form's key starts with `embed-` and no key of the signed way may. `enquiries.form_version_id`
names the version a visitor was shown, and the database refuses a row whose key and version
disagree; such a row's `delivery_id` starts with `form:`, which no signed message's id can.
`enquiry_form_callers` (a keyed mark that changes daily, never an address) and
`enquiry_form_passes` hold the open way's counts, which #4211 fills and sweeps.

### Client reference files

`client_references` holds each uploaded reference on one business and client, with
its uploader person and actor, original name, declaration, six note fields and
state. Composite foreign keys keep the client and uploader in the
same business. The uploader identity, client, declaration and object key are fixed
after insertion.

A reference is `pending` until its upload is whole, `waiting` while it is checked,
then `ready` or `refused` with one reason: `virus`, `unreadable`, `mismatch` or
`missing`. From any state it can be `removing`. `client_reference_guard`
(20261229102000, #4004) holds the steps, by who takes them:

| Who                     | May do                                                                                                                    |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| The application         | Insert `pending` with no upload; name the upload once; `pending` to `waiting`; any state to `removing`; delete from there |
| `ops_astro_scan_path`   | `waiting` to `ready`, with an engine and a time, or to `refused`, with a reason                                           |
| `ops_astro_reopen_path` | `ready`, or `refused` as `missing`, back to `waiting`                                                                     |
| The database's owner    | Any state to `removing`, and delete from there                                                                            |

Everything else is refused, to the owner too, and the declared size, digest and
key never change. The guard is no definer function: it judges `current_user`,
which is the login's own name for the application and the mail worker, so it names
the other three and holds everybody else as the application. Notes and
`updated_at` are outside it. "Upload again" is always a new row with a new key.

`file_scans` holds one row per checked reference. The trigger `file_scan_made`
writes it as the reference becomes `waiting`, taking the key, size and digest from
the reference itself; the application has no insert, and stamps only
`object_removed_at`, `audited_at` and `found_changed_at`. The last is set when a
download finds that the store holds another object than the one scanned, by the
statement that writes one `stored-file-changed` signal to `ops.api_events`. The
trigger `file_scan_found_changed` sets it once, at the database's own time, and
refuses to move or empty it; a reopening empties it. No download, verdict or limit
reads it. `waiting_since` says since when a file is being checked. The row goes with
its reference.

`ops.api_events` also takes `stored-file-stuck`: the object of a refused file, or of
a file being removed, is still at the store after a day; `stored-file-waiting`: a file
has waited over an hour for its check; `file-scanner-silent`: the scanner was not seen
for 15 minutes; and `file-scanner-signatures-old`: its signatures are over 24 hours
old. Each is its kind alone and names no file, client or person. When the operator was
told of the last two stands in `silence_told_at` and `signatures_told_at` on
`ops.file_scanner`, the only columns there the application writes.

A scanner on another machine calls four functions in `ops` through a login that is
a member of `ops_astro_scanner` alone, and reads no table:

- `claim_file_scan(business)` gives the oldest due scan and a claim that lasts ten
  minutes.
- `land_file_scan(business, scan, claim, verdict, reason, seen_bytes, seen_digest,
seen_tag, engine, signatures_at)` lands one verdict once, under the live claim.
  `clean` needs the declared bytes and digest, the store's tag of what was scanned
  and signatures under 48 hours old. A late or second call answers false and
  changes nothing.
- `defer_file_scan(business, scan, claim, reason)` puts a failed scan off for 1, 5
  and 15 minutes, then an hour each time. The reason is `absent`, `time_out`,
  `link_lost`, `engine_gone` or `other`; any other word changes nothing. `absent`,
  the store has no such object, ends at the fifth time as `missing`.
- `file_scanner_beat(engine, signatures_at, self_test)` keeps the heartbeat in
  `ops.file_scanner`.

A landing locks an imported file's row in `client_reference_copies` first, then
the reference, then the scan, and waits for neither the client nor the business.

`ops.file_uploads` says whether uploads are on. They are off as installed.
`ops.set_file_uploads(turn_on, by_whom, bucket_answer)` is granted to no role, so
only the database's owner calls it. It refuses `on` unless the scanner was seen in
the last 10 minutes, its signatures are under 48 hours old and its last self-test,
under 2 hours old, was good.

`ops.reopen_file_scan(business, reference, reason)` is the owner's step after
files were restored from a copy: a `ready` file, or one refused as `missing`, is
checked again. A file refused for any other reason is uploaded anew. Each
reopening leaves the verdict that stood before in `ops.file_scan_reopenings`.

`sweepFiles` is one pass over one business's files, as the business's worker. A
file, client or removal somebody else holds is left for a later pass, never waited
for. Each step is a transaction of its own. One that fails holds back no other; the
pass fails once all have had their turn:

- It writes the audit entry of each verdict and each reopening, and stamps
  `audited_at`. The scanner reaches no table, so it can't write them itself.
- It removes the stored object of one refused file and stamps `object_removed_at`.
  A file refused as `missing` is left alone: its owner may just have put it back.
- It finishes one removal that has stood in `removing` for five minutes, for the
  person who asked. The start still counts against the upload limits. The chain says
  `reference.remove_finished`, by the worker, under the operation the person asked
  with. If the store refuses, nothing is filed and a later pass tries again.
- It counts the refused files' objects and the removals still owed after 24 hours,
  and writes one `stored-file-stuck` signal in 24 hours for the business. The worker's
  audit entry `reference.clean_up_stuck` stands beside it and marks that it was told.
- It counts the files not checked an hour after `waiting_since`, however often the
  scanner put them off, and writes one `stored-file-waiting` signal in 24 hours for the
  business, marked by `reference.check_overdue`. Neither signal silences the other.
- It writes `file-scanner-silent` when the scanner was last seen over 15 minutes ago,
  and `file-scanner-signatures-old` when its signatures are over 24 hours old: once as
  it begins and once in 24 hours while it lasts, for the whole installation. The marks
  are `silence_told_at` and `signatures_told_at` in `ops.file_scanner`; a recovery
  empties them. A scanner never seen is silent only while uploads are on.

The object key is exactly four UUIDs: business/client/reference/object. The database
checks that shape against its row IDs. Original names and note values stay in this
table; command receipts and audit events contain neither. Signed part URLs are
response-only and regenerated under current uploader authority on retry. A ready
row requires scan metadata. The application role is tenant wrapped and
restricted-calls proofs cover table and column grants.

Submission and reference mutations lock the client before the reference, then
recheck current authority. No reference holds up a brand voice submission, whatever
its state. List, signed read and removal are #2736. The scanner itself is #4004 and
operator activation is #2045.
