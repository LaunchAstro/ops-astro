# Database conformance, and what each of its two jobs proves

Item 6 of the PG0 product ticket asks for a hosted job that runs a part's
named invariant suite and the affected conformance suites against a real
database, and fails when any database test skips.

This file keeps two things apart, because collapsing them is the failure the
ticket names.

## Proving the gate

`database conformance gate` runs `pnpm run db:cases`. Those probes start a
throwaway Postgres of their own, or use the database named by
`DB_CONFORMANCE_CASES_URL` when it is set, run controlled fixture suites
through `scripts/db-conformance.mjs`, and assert what the runner refuses:

- a fixture suite that reaches the database passes;
- a fixture suite with one `test.skip` fails, and the skipped test is named;
- a manifest naming a suite that is not on disk fails;
- a run in which zero tests executed fails;
- a suite that passes without the database recording a transaction fails;
- a named suite vitest never discovered fails, and the path is named;
- a run vitest itself reported as failed fails, with every counted test passing;
- a suite that reaches the database does not cover a sibling that does not;
- a named suite runs alone: vitest reads a path as a substring, so
  `invariant.test.ts` would also run `invariant.test.ts.db.test.ts`; every
  other file the path selects is excluded, and a report holding any other
  file fails;
- an empty manifest fails;
- a missing `DATABASE_URL` is refused rather than skipped.

These probes need Docker, or a database named by `DB_CONFORMANCE_CASES_URL`.
Each throwaway container is ready when `pg_isready -h 127.0.0.1` succeeds
inside it. On a fresh volume the image's init server listens on the Unix socket
only, so a socket check can pass before TCP is up. `tests/ci/db-ready-race.mjs`
reproduces that race (26 of 30 at a 100 ms poll with the socket check, 0 of 30
with TCP).
When neither was there they used to skip, and `pnpm run db:cases` exited 0
with eight probes unrun. That happened in CI too, where it made
`database conformance gate` green over a job that had proved nothing. This
file exists to refuse a skip, and skipping the whole file is the largest skip
available. So the probes now read `CI`: with it set and no database reachable
they fail, naming the reason, and the job goes red.
Locally, with `CI` unset, the skip and its message stay, because a developer
without Docker is not a broken hosted job.

A green on this job proves the enforcement works. It proves nothing about the
product.

## Claiming product conformance

`database conformance` runs `pnpm run db:conformance` against Postgres
service containers, reading the named suites through
`scripts/named-suites.ts`. A test names itself, in one line among the comment
lines it opens with, so two pull requests that add suites never edit the same
file:

```ts
// @database-suite invariant isolation: what it proves
```

The kind is `invariant` or `conformance`; `isolation` stands there when
`isolation tests` runs it, in place of the `database conformance` shards. To
name a suite, write its line; to stop naming one, delete its test file. The
reader refuses a line without a known kind or a reason, two lines in one test,
or the old lists (`tests/db/named-suites/`, `tests/db/isolation-suites.json`)
beside them, and names the file. A change begun with the form before it, a file
`tests/db/suites/<path>.json` for the suite `tests/<path>`, is still read; a test
named in both forms is refused. The old lists' comment lines are kept, unchanged,
in `tests/db/suites-history.json`.

Taking out one of those lines would drop a suite with no list diff to show it,
so `database conformance gate` runs `node scripts/named-suites.ts kept
<base>` on every event. On a pull request or a merge group it runs through
`scripts/merge-group.mjs each`, once per pull request the check judges: on a
pull request the base is the pull request's base. On a group it is the base
branch's tip as merge-group.mjs fetches it, which is why the job checks out
the full history, and every run compares the whole checked-out group with
it, so one pull request's drop fails each run. On a push the base is the
push's `before`. It reads the manifest at the base from git in whichever
layout the base has (the single file, the per-area folder or one file per
suite), and fails naming each suite the base named, or marked isolation,
that the head does not, unless the change deleted its test file.
A renamed test file (git's rename detection, a change of case included) takes
its suite with it: the new path must be named with the same kind, and marked
isolation when the old one was, or the step fails naming both paths. A rename
git does not detect (a file moved and much rewritten) counts as a deletion, so
it shows in the change as a deleted test file. A base
it cannot read, an id that is not 40 or 64 hex, an all-zero base or a failed
git command fails the step.

Run one after another the named suites took 40 to 50 minutes, so the hosted
job is a matrix of shards (`database conformance shard <i>`), each running
`db:conformance --shard <i>/<n>` against a Postgres of its own. The required
check is the aggregate job named `database conformance`: it needs the
contamination gate and every shard, and fails unless all of the shards
succeeded, a skipped or cancelled shard included.

The shards run in the merge queue and on a push to `main`, never on a pull
request but a pre-check batch (CI-SPEED, light pull requests). A pull request's checks are the light
set and flag issues; the full set runs in the merge queue, which is the only
way into `main`. So on a pull request the shards skip and the aggregate passes
on that skip when the contamination gate passed, and nowhere else. A failed,
cancelled or skipped gate skips the shards too, and that skip fails the
aggregate, so a red gate never shows a green `database conformance`. On a
merge group or a push a skipped shard fails it, and a failed or cancelled shard
fails it everywhere.
`isolation tests` defers its suites to the queue the same way, still reporting
under its name.
A pre-check batch (#1918) is a pull request labelled `precheck-batch` whose
head is a branch of this repository. With `ci-next` it runs the merge-group
set on hosted runners: the shards run, `scripts/ci-scope.ts` runs every suite
and defers nothing, and the aggregate needs every shard and isolation shard to
succeed, as on a group. A fork's pull request is never a batch. A green `database conformance` on a pull request therefore
proves nothing about the suites; builders run the full `pnpm check` locally,
and `pnpm db:conformance` against a local database for a change that reaches
the database, before declaring ready.
`scripts/db-shards.ts` splits the run items by the seconds in
`tests/db/shard-plan.json`; an item with no timing weighs the median, so a
newly named suite is assigned without editing that file, which only keeps the
shards even. A suite too long for one shard is listed under the plan's `parts`
and runs as k items, each with `SUITE_PART=i/k`; the suite registers only its
part's cases (`inPart`), so each case runs once, in one part.
`tests/acceptance/d06-generated.test.ts`, about 95 minutes whole, runs in 18,
and `tests/acceptance/d06-agent.test.ts`, about 10, in two.
With `D06_TURN=<n>` up to seven cells of one command on one surface in
d06-generated, and of one operation in d06-agent, share one piece of valid work
(`tests/acceptance/d06-groups.ts`). Without it both run their first form, every
cell on work of its own: whole once a week, and before a release that touches
commands, access or money. Two kinds of fault can hide behind a neighbour in one
run of the shared form: a field accepted only on untouched work shows when it
stands first in its group, and a harm the next refusal puts right when it stands
last. The number, one more at each whole run, moves the places round; the first
form catches both wherever they stand. The report prints the number, and the same
number repeats the run.
`tests/ci/db-shards.test.ts` proves every item lands in exactly one shard and
every case of a split suite in exactly one part.
`isolation tests` runs the same way in six shards (`isolation tests shard
<i>`), and `local checks` in six, split by measured time
(`scripts/ci-shards.ts`, `tests/ci/ci-shard-plan.json`); each required name is
an aggregate that passes only when every shard succeeded, and
`tests/ci/ci-shards*.test.ts` prove every suite, step and test file runs in
exactly one shard.
The isolation suites run in the `isolation tests` shards alone: the
`database conformance` shards split the other run items
(`--without-isolation`, `scripts/db-shards.ts` `databaseItems`; the
look-ahead, with no isolation shards beside it, runs every item), and the `database conformance`
aggregate waits on both matrices, so on a merge group or a push it passes only
when the isolation shards succeeded too. `tests/ci/db-census.test.ts` reads
every shard's own `--list` and proves the two matrices together run each named
item exactly once.

Since CIITEM3 (the owner, 12 October 2026: every job in about 10 minutes)
there are 30 shards, and `node scripts/db-census.ts` lists every run item's
tests with vitest and shows the 16-way and 30-way splits hold each item once
and the same number of tests.
Each shard also starts from one migrated template rather than migrating every
database from empty: `tests/support/migrated-template.ts` migrates
`migrated_<digest>` from empty once (the conformance runner builds it before
its first counter read, locking in `postgres`, and a suite's global setup only
reads it beside the configured database, so rule 7's counter does not move,
even with `postgres` configured, as `pnpm db:cases` proves), and
`createFreshDatabase` clones it.
`tests/support/migrated-template.test.ts` proves a clone equals a database
migrated from empty, catalogue and privileges alike, and
`tests/support/template-lock-and-clone-catalogue.test.ts` that builders share
one lock, leave template1 free, and that the comparison sees disabled triggers
and membership options. A suite that must migrate
itself passes `fromEmpty` or its own `migrationsDirectory`, and
`OPS_ASTRO_DB_TEMPLATE=off` sends every suite the old way. The Postgres 18
look-ahead runs the same suites by hand only (`.github/workflows/lookahead.yml`),
not on pull requests or the queue, and reports a failure on one standing issue. Each shard still checks the
whole manifest for rules 2 and 3 below, and applies every other rule to its
own items, one at a time.

**The manifest is the authority.** It holds two lists of paths from the
repository root, and the runner runs every suite in both:

- `invariant`: a part's own named invariant suite, the one that proves the
  thing that part exists to hold.
- `conformance`: the conformance suites a change to that part affects.

A part that lands adds its suites to the manifest, and that is the whole
registration. No count of them is written down here, in the runner or in any
other document, because a number written down is a number the next part makes
wrong: read the manifest for the current set. Its `comment` array records which
part contributed which entries, and which suites are deliberately absent and why.

**A pure unit suite must not be named.** The runner requires each named suite
to move the database's transaction counter during its own run (rule 7 below),
so naming a suite that touches no database fails the job, correctly. The
manifest's comment names the suites this applies to.

**A suite that needs more than a database is not named either.**
`tests/api/server-onerror.test.ts` and `tests/cli/mounted-cli.test.ts` each
spawn the real `apps/api/server.ts` on the loopback port `SURFACE_API_PORT`
names, and without it every case that spawns it is skipped
(`server-onerror.test.ts`'s 'U1: the real server answers a tampered decision
with the named fault', `mounted-cli.test.ts:31`, `:77`). The runner passes its
environment through and does not set that port
(`scripts/db-conformance.mjs:242`), so naming them would fail the job on a skip.
`tests/acceptance/restart-and-expiry.test.ts` stays out for the same reason: its
container-restart case skips unless `L5_RESTART_CONTAINER_NAME` names the
container (`restart-and-expiry.test.ts:135-139`), which `pnpm verify:restart`
does. Each runs as its own step with its variable set.
`tests/acceptance/restart-http.test.ts` is unnamed for the same reason: it skips
unless `L5_RESTART_CONTAINER_NAME` and `L5_RESTART_API_PORT` are both set
(`restart-http.test.ts:53-55`). `tests/pickup/pickup-replay-restart.test.ts`
skips unless `PICKUP_REPLAY_API_PORT` names a port and
`PICKUP_REPLAY_PG_CONTAINER` names its own container
(`pickup-replay-restart.test.ts:27-35`).

`tests/db/named-suite-manifest.test.ts` fails when a suite that reaches
`tests/support/fresh-database.ts` through its
imports is neither named in the manifest nor listed there as unnamed with its
reason (`NOT_NAMED`), or is listed but missing from the manifest's comment. It
opens no database itself, so it is not named.
`tests/cli/operation-id-login-and-stdout.test.ts` is listed there as a pure unit suite: it runs
the CLI against HTTP stand-ins, moves the counter by 0, and its terminal case
skips without a terminal (`operation-id-login-and-stdout.test.ts:186`).

`pnpm db:conformance` needs a database. The runner itself refuses without
`DATABASE_URL` (`scripts/db-conformance.mjs:80-85`) and passes it to each
child vitest process. The named suites then build their own throwaway
databases through `databaseUrlFromEnvironment` in
`tests/support/fresh-database.ts`, which takes
`DATABASE_ADMIN_URL` first and falls back to `DATABASE_URL`. Creating a
database and a login role is the owner's work, and the local contract gives
`DATABASE_URL` to the runtime role `app`, which owns nothing and may create
nothing. So **export `DATABASE_ADMIN_URL` as well as `DATABASE_URL` when you
run this locally**. In the hosted job one URL is enough, because the service
container's URL is already the owner's.

A green here means what the last line the runner prints says it means: the
named suites ran against a real database and none of them skipped. That holds
for the merge queue's run, a push to `main` and a pre-check batch; on any other
pull request the runner does not run, and the green says only that the gate passed and the shards
skipped there. It does not
mean the product is correct, and it does not mean anything is accepted. It is
the floor the other refusals stand on, not a verdict.

## The sequencing: hosted publication and landing

**Everything in this section is a publication and landing requirement for the
hosted repository.** It describes what must be true before a port is dispatched
there, and it is not a prerequisite for building locally: local construction is
authorised while the public gates stay held, and
[the local slice](../local/README.md) is the scope of what is being built. Read
this section when landing a change publicly, not when starting the slice on
your own machine. Nothing here records that any of it has happened.

An earlier version of this file said that a job failing closed on a missing
product suite cannot be bound as a required context before the first product
suite exists, because binding it would block every pull request until that
suite lands, including the pull request that lands it. That is false. A
required context is evaluated on each pull request's own head. The pull
request that adds the first named suite runs `database conformance` against a
manifest that names that suite, and passes. There is no deadlock, and there is
no new gate here for anyone to rule on.

The ticket already settles the timing. Its acceptance criterion is that the
hosted job "is bound as a required context before the first port dispatch"
(the PG0 product ticket, item 6, held outside this repository): before the
first port is dispatched, not during or after the first port's pull request.

The two context names are exactly:

- `database conformance gate`
- `database conformance`

The order:

1. PG0 lands first, through its normal owner merge gates: act 1, the review
   evidence, and Nathan's merge.
2. Before the first port is dispatched, Nathan binds `database conformance`
   and `database conformance gate` as required contexts on ruleset
   `23396133`. That is owner-only, and nothing in this file authorises it.
3. The first port head carries its real named invariant and conformance suites
   by their own lines, and must pass `database conformance` on
   its own head.

### What the job's result means now

The manifest is no longer empty. It names the suites
the landed parts contributed, so a failure of `database conformance` is now a
real one: a suite missing from disk, a skipped test, a run that executed
nothing, a named suite the database never heard from, or vitest's own verdict.
Read the failing line; the runner names the path it is talking about.

Whether either context is bound as required on ruleset `23396133` is owner-only
and is not recorded in this repository. Check the ruleset rather than inferring
it from this page. Nothing here authorises binding it.

The empty-manifest refusal stays in the runner even though the manifest is
filled. It is what stops a later change emptying the list and collecting a
green tick beside the words "database conformance" that would mean only that
nothing ran. A check that passes when it did nothing is worse than no check,
because it is quoted later as evidence. That refusal and the missing-suite one
are what make step 3 worth anything.

No sequencing conflict remains between this job and the ticket.

## What the runner enforces

`scripts/db-conformance.mjs` exits 0 only when all of these hold:

1. `DATABASE_URL` is set and the database answers;
2. the manifest names at least one suite;
3. every named suite exists on disk;
4. more than zero tests executed;
5. no test was skipped or marked todo;
6. no test failed (on a merge group, a suite re-run under the timing-failure
   rule below is judged on its re-run);
7. the database's own transaction counter moved while **each named suite**
   ran, measured around that suite's own run;
8. every suite the manifest names appears in vitest's report, matched on the
   resolved file path, with tests of its own that ran and none skipped;
9. vitest itself reported nothing wrong: its process exited zero without a
   signal, and the report's `success`, its errors and each file's `message`
   are clean.

Rule 7 is the one worth explaining. A suite can pass with every database
assertion deleted, and rules 4 to 6 will not notice. The runner reads
`pg_stat_database` before and after, and measures what its own reads cost
first, so the threshold is calibrated on that database rather than guessed.

That counter used to be read once around the whole run, and a whole-run number
belongs to no suite in particular. Two named suites, one reaching the database
and one holding nothing but `expect(1 + 1).toBe(2)`, both passed: the first
moved the counter and the second was carried by it. So the runner spawns
vitest once per named suite and reads the counter either side of each, and a
suite whose own run moved nothing is named on its own line. The rule costs
one vitest process per suite instead of one for the manifest, and that cost is
what makes the number belong to a path rather than to a total.

Nothing vitest runs before a suite may use that database. The vitest global
setup, `tests/support/global-setup.ts`, ensures the migrated template, which
creates the cluster-wide roles. The runner has built it already, so the setup
only reads it, beside the configured database. Run through the configured database, it moved the
counter by 15 on a new cluster and by 3 on a warm one, so a suite that never
touched the database looked as if it had.

Rules 8 and 9 close two greens that rules 4 to 6 cannot see, because those
three read aggregates and an aggregate has no idea which file it came from or
how the run ended. Both were observed, not theorised: the runner returned exit
0 on each.

Rule 8 is the named-but-undiscovered suite. A manifest can name a file that
exists on disk and sits outside vitest's discovery. The runner's disk check
passes, vitest never loads the file, the other named suites supply the counts,
and the summary reads "2 named suite(s), 1 test(s): 1 passed". So every manifest
path must now be bound to an entry in `testResults`, and a suite absent from the
report is a failure naming the path. Aggregate counts never satisfy this on
their own.

Rule 9 is vitest's own verdict. An unhandled rejection fails the run, and
vitest exits with status 1, while every test it counted still passes. So
`numFailedTests` stays 0 and rule 6 sees nothing: the runner, reading only the
counts, printed "2 passed, 0 failed" and itself exited 0. It now reads
vitest's exit status and signal as well as the report's own error fields, and
any of them makes the runner exit 1 naming what vitest reported, whatever the
counts say.

## The timing-failure rule

The owner's ruling of 18 October 2026 (register item 50a, #1857): a
merge-group failure in a suite the group does not touch, which passes on one
automatic re-run, is timing, not a defect in the group. Each such failure threw
a group out and rebuilt every group behind it.

- **One re-run, merge groups only.** `scripts/timing-rule.ts prepare` writes
  the run's plan in a step of its own, and the runner reads it with
  `--timing-rule`. A suite that failed only on its tests (vitest exited 1 on a
  readable report of that suite alone, nothing skipped, nothing raised outside
  a test, unhandled errors included, which `scripts/vitest-unhandled-errors.mjs`
  counts because vitest's JSON report leaves them out, and its counter read), and that the group's diff does not reach through
  `scripts/import-closure.ts`, runs once more in the same job. A pass is logged
  as timing in the job summary and as a warning: suite, failed tests, run id
  and the group's pull requests. A second failure blocks. Every rule above
  judges the re-run. A push, a pull request and the nightly re-run nothing.
- **Twice is quarantine.** `.github/test-quarantine.json` lists a suite with
  its reason, owner, ticket, `added`, `expires` (at most 14 days later) and the
  two runs its timing failures were seen in. While its ticket is open and its
  entry unexpired, a merge group that does not touch it leaves it out, and
  `.github/workflows/quarantine-nightly.yml` runs it each night on Postgres 17.
  A shard whose whole share is left out passes, as there is nothing left to run.
  A closed ticket or a passed expiry puts it back; the fix's pull request
  removes the entry.
- **Fails closed.** A malformed, unticketed, over-14-day, future-dated,
  duplicate or unnamed entry, an isolation suite, or a ticket that is a pull
  request or does not exist fails the shard. A ticket that cannot be read keeps
  its suite in the group. A touched suite is never re-run and never left out.
  Tickets are read with no token, as this repository is public: no `ci.yml`
  job but the gate holds one (CQ-16). The `isolation tests` shards only re-run
  (`--rerun-only`) and read no ticket (CQ-15).

This is the one exception to "no test dropped", and only for listed suites.
`tests/ci/timing-rule.test.ts` and `tests/ci/db-conformance-timing-rule.test.ts`
prove it.

## Credentials

There are none. The service container is given a throwaway password in the
workflow file, it is thrown away with the container, and it reaches nothing
else. Neither job uses a repository secret, and neither should: a check
that needs a real credential to prove a database was reached is proving
something other than what it claims.
