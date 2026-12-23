# The local slice

<!-- SPDX-License-Identifier: AGPL-3.0-only -->

How to start the task slice on your own machine, how to check it, and what it
does not do. Companion files describe the parts:

- [DATA.md](DATA.md): the Postgres, the migrations, the fixed slots, the seed.
- [API.md](API.md): the HTTP boundary, its routes, its envelope and its refusals.
- [AUTHORITY.md](AUTHORITY.md): credentials, membership, grants and delegation.
- [RUNTIME.md](RUNTIME.md): propose, decide, pick up, hand back, recover.
- [WEB.md](WEB.md): the screens, their tests and the gaps against the mockup.
- [PROOFS.md](PROOFS.md): the assembled acceptance proofs in `tests/acceptance/`,
  how to run them, and the proofs that could not be written.
- [CLI.md](CLI.md): the command line, which calls the same API as the app.
- [LOCAL-AGENT.md](LOCAL-AGENT.md): the agent side panel on GPT through the owner's
  ChatGPT plan, on the laptop only (`local-gpt`).
- [OLLAMA.md](OLLAMA.md): the agent side panel on Qwen or Gemma through Ollama
- [OPENROUTER.md](OPENROUTER.md): the side panel on a paid model through OpenRouter, held against the AI chat budget
  on the same machine as the API (`ollama`).
- [INDEPENDENT-REVISION-REVIEW.md](INDEPENDENT-REVISION-REVIEW.md): external review runs,
  exact-revision self-approval and the migration rollout check.
- [AGENT-TESTS.md](AGENT-TESTS.md): the agent case sets, their results file and
  saving Astra's review, on the replay fake and, owner-started, on the plan.
- [LANGFUSE.md](LANGFUSE.md): inspect the existing M5 trace target and stage
  the no-content exporter without changing running services.

If you are new, read [Pickup and debugging](#pickup-and-debugging). It covers
how a request travels, what to check before restarting anything, which command
proves what, and what a bug report has to carry.

## Pick up here

If you are new to this checkout, read this section first.

- **Where state lives in the repository.** How the slice is built:
  `docs/local/` (this file and the others above). Settled decisions:
  `docs/current-decisions.md` and `docs/adr/`. Demonstrated failures that have
  no executable check yet: `docs/TRAPS.md`. The proofs:
  `tests/acceptance/`, described in [PROOFS.md](PROOFS.md). The database suites
  that conformance must run: one file each under `tests/db/suites/`.
- **Where state does not live.** Run status, reviews and acceptance records are
  kept with the build run's evidence, outside the tree. A checkout may carry an
  ignored `.local/run-context.json` that points there ([below](#the-optional-local-run-pointer)).
  If it is missing, nothing about completion follows from that.
- **Implemented, tested, accepted.** These are three different claims.
  Implemented means the code is on the branch. Tested means a named command
  passed on a merge trial. Accepted means a review recorded it against a head.
  [PROOFS.md](PROOFS.md#current-counts-and-what-they-are) labels each count. No
  count in this repository is an acceptance.
- **Start the stack.** Follow [Start it](#start-it). If another person or lane
  already uses the default ports on this machine, give your stack its own ports
  and database instead of sharing theirs.
- **One command to check it.** `corepack pnpm verify:slice` prints one line per
  case. Any `unrun` line comes with its reason.
- **The command line.** `corepack pnpm cli <operation>` calls the same API as
  the app, as a person or (with `--agent`) as an agent; see [CLI.md](CLI.md).
- **Stop only what you started.** Record the PIDs you start and kill only those
  PIDs. Never kill by pattern ([Stopping what you started](#stopping-what-you-started)).
- **The delegation credential key.** Agent pickup credentials are derived
  under a local key kept outside the database and outside tracked files. The
  key comes from the environment (`DELEGATION_CREDENTIAL_KEY_ID` and
  `DELEGATION_CREDENTIAL_KEYS`) or from the ignored `.local/delegation.env`.
  `db:seed` creates that file once, or the API creates it on first use, and
  neither rewrites it. With `DELEGATION_CREDENTIAL_KEY_FILE` set in the
  environment, the server does not read `.local/delegation.env`. Back it up
  with the
  database; a database restored without it cannot replay a lost pickup
  response ([RUNTIME.md](RUNTIME.md#the-delegation-credential-key)).
- **The seed can change the external party's password.** See
  [the external party's login](#the-external-partys-login) before you run
  `db:seed` against an identity service someone else uses.

Everything here is local. Every container and every process listens on a
loopback address of this machine. Nothing is deployed or published, and no
hosted service is involved.

## Prerequisites

- **Node 24.** The major is pinned in `.nvmrc`. The API runs its TypeScript
  directly under Node's own type stripping, so it needs 24 or newer.
- **pnpm through corepack.** The version is pinned in `package.json`. Use
  `corepack pnpm …` and there is nothing to install globally.
- **Docker.** Postgres and GoTrue run as containers. Postgres runs from the
  digest pinned in `docs/supply-chain-pins.md`; GoTrue runs from the tag
  `gotrue:v2.192.0` named in `scripts/local/auth-up.sh`, not from a digest.

Then install the workspace once, from the repository root:

```
corepack pnpm install
```

`pnpm check` also needs Python 3.11 or newer, Git and Gitleaks. The slice itself
does not.

## Start it

Run these in order. Each step is idempotent, so running it twice does the same
as running it once.

```
corepack pnpm db:up && corepack pnpm db:migrate && corepack pnpm auth:up \
  && LOCAL_SEED_MADE_UP=confirm corepack pnpm db:admit \
  && corepack pnpm auth:seed && corepack pnpm db:seed
```

- `db:up` starts the Postgres container on `127.0.0.1:54390` against a named
  volume, creates the migration and runtime roles, and writes `DATABASE_URL`
  and `DATABASE_ADMIN_URL` to `.local/db.env`. It waits for
  `pg_isready -h 127.0.0.1` over TCP, because a fresh volume's init server
  answers the Unix socket before TCP is up. `auth-up.sh` and
  `pnpm verify:restart` wait the same way.
- `db:migrate` applies the migrations and records them in the ledger. It runs
  before `auth:up` here because it refuses to apply anything while another
  session is connected to the database, and GoTrue holds sessions there.
- `auth:up` starts GoTrue on `127.0.0.1:54391` and writes `.local/auth.env`.
- `db:admit` vouches for the database before the first sign-in is written.
  The seed's made-up guard (`scripts/ops/made-up-only.ts`) opens an unmarked
  database only while no tenant or sign-in table has ever held a row, so this
  step puts the guard on every tenant table and on `auth.users` and marks the
  database. The guard keeps the local seed's address list across later seed
  runs, including its agent and external-party addresses. A sign-in at a listed
  address still waits for the seed step that created it to vouch for its ID.
  `db:seed` refuses an owner-written sign-in even at a seed address, and the
  next `db:admit` refuses an extra sign-in written between runs.
  `LOCAL_SEED_MADE_UP=confirm` is you saying the database is new and made-up;
  once it is marked, the step judges it again and keeps the mark. It refuses a
  database that has held a row, or whose guard has noted a write it cannot
  vouch for.
- `auth:seed` mints the synthetic logins and writes `.local/synthetic-users.json`.
  It uses `DATABASE_ADMIN_URL`, or `.local/db.env`, to vouch for each ID returned
  by a successful create. Finding an existing login or resetting its password
  never vouches for it.
- `db:seed` maps those subjects to people, memberships and grants. It seeds no
  task. Nobody would have created a seeded task, and it would make the
  acceptance cases pass without the product working.

An interrupted create can leave a sign-in waiting for provenance. A rerun then
refuses with `rebuild the local database`. Extra local sign-ins created by
`tests/browser/c58-no-draft-world.mjs` or `scripts/security/scan-login.mjs` with
`SCAN_LOGIN_PLACE=local` also make the next seed refuse. Run those tools on a
disposable stack. Rebuild only a local database whose contents may be discarded,
then follow the full start order above. Restarting `db:up` or confirming again
keeps the existing database and does not clear the refusal. The guard does not
inspect sign-ins written before it was installed. Use a fresh local database for
provenance checks.

Before the API starts, name the deployment's businesses for restart
recovery in `.local/recovery.env`. The file is gitignored, and
`apps/api/server.ts` reads it beside the other `.local` files
(`localEnvironment`); a value set in the real environment wins. The seeded
local install is `alpha` and `bravo`:

```
printf 'RECOVERY_BUSINESS_KEYS=alpha,bravo\n' > .local/recovery.env
```

The API refuses to start without it. Every start and restart of the API process
replays each named business's recorded, unclassified transitions in its own
transaction before it binds the port ([RUNTIME.md, "Restart recovery at API
startup"](RUNTIME.md#restart-recovery-at-api-startup)). `RECOVERY_BUSINESS_KEYS=none`
is the only way to say there are none, and the server then logs `restart
recovery: explicitly no deployment businesses`. A blank or missing value is a
failed start, never an empty scope, and so is a key that resolves to no
business (`parseRecoveryScope` and `recoverDeployment` in
`apps/api/recovery-entry.ts`). `scripts/local/api-up.sh` needs no argument for
it.

Then the two servers, each in its own terminal or backgrounded:

```
corepack pnpm api:up    # http://127.0.0.1:8790
corepack pnpm web:up    # http://127.0.0.1:5190
```

Open `http://127.0.0.1:5190/`. The web server proxies `/api` to the API, so
the browser makes only same-origin requests.

`corepack pnpm db:down` stops the database container. It keeps the named
volume, so the data survives.

To upgrade an existing install to a newer head, stop the application first.
The runner checks for it: with a migration pending and any other session
active, in a transaction or holding a lock, it applies nothing and names
each one. It cannot tell a stopped application from an idle one, so the stop
below is your step
([DATA.md, "Upgrade"](DATA.md#upgrade)).

1. Stop the API: `kill <pid>` on the process you started with `api:up`, as
   [Stopping what you started](#stopping-what-you-started) says.
2. Stop GoTrue: `docker stop ops-astro-local-auth`. It connects to the same
   database as `postgres` (`scripts/local/auth-up.sh`), so the runner counts it.
   The web server does not connect to the database and can stay up.
3. `corepack pnpm db:migrate`. On an install from before migration
   20261223081500, run `corepack pnpm db:seed` too: it sets the test mark,
   without which a made-up install refuses client data (#319).
4. Start them again: `corepack pnpm auth:up`, then `corepack pnpm api:up`.

A refusal exits 2 and prints each session it found, one per line:

```
db-migrate: migrate: refusing to apply 8 pending migration(s) (0024_..., ...) while 1 other session(s) could be using the old schema (active, in a transaction or holding a lock): ... Nothing was applied. The database is still at 0023_delegation_revocation_cause. Stop the application (the API and GoTrue) and anything else working on this database, then run it again.
db-migrate:   connected: pid 283, login app, application "postgres.js", from 127.0.0.1, since 2026-09-24 16:57:14+00, state idle in transaction, transaction since 2026-09-24 16:58:02+00, holding ExclusiveLock on virtualxid
```

Nothing changed. A run is one transaction, so a refusal, at whatever point
it came, leaves the database at the version it started at, and so does a
migration that fails. Stop whatever the lines name, whether an API, GoTrue, a `psql`
you left open or a test run, and run `db:migrate` again. There is no flag or
variable that skips the check. With nothing pending it passes even while the
application runs, so running `db:migrate` against an up-to-date install is
harmless. [DATA.md, "Upgrade"](DATA.md#upgrade) has the detail.

## Signing in

The synthetic logins live in `.local/synthetic-users.json`, written by
`auth:seed`. That file is gitignored and holds the email addresses, passwords
and GoTrue subjects; read it there. No password appears in this repository,
and none should be pasted into one.

`auth:seed` writes seven of them:

| Login                | Business |
| -------------------- | -------- |
| `ada@alpha.local`    | alpha    |
| `owen@alpha.local`   | alpha    |
| `mia@alpha.local`    | alpha    |
| `noah@alpha.local`   | alpha    |
| `orphan@alpha.local` | alpha    |
| `bea@bravo.local`    | bravo    |
| `ben@bravo.local`    | bravo    |

The staging reset (`scripts/ops/staging-reset.ts`) also uses the made-up
operator `olive@alpha.local` (alpha), who holds
`operations:manage` there.

These are addresses, not contact details. RFC 6762 reserves `.local` for
multicast DNS and it cannot be delegated, so none of them reaches a mailbox.
The public content check allows exactly these eight by name
(`scripts/public-addresses.mjs`, `publishedAddresses`). It reports a ninth
invented login until that login is added here and to that list.

There are two businesses, keys `alpha` and `bravo`. The business you type on
the sign-in page chooses the `/api/b/<key>` route prefix. That only picks a
route. The API resolves who you are and what you may see on the server.
[DATA.md](DATA.md) names which identities carry which negative case.

### The local trial owner

`owen@alpha.local` is a made-up alpha owner with only `conversation:write`.
Ada remains an administrator, Noah remains a member with no grants, and the
orphan login still has no membership. The fixture changes no runtime owner check.

Run the [start sequence](#start-it), including `auth:seed` then `db:seed`, to
add the owner to a new or existing confirmed made-up stack. Read the owner's
credentials from `.local/synthetic-users.json` and sign in to alpha. Each
rerun finds the same owner membership; no membership edit is needed. The
made-up-data guard refuses seeding a real installation.

The owner-only offer can be checked without a model call:

```sh
corepack pnpm exec vitest run tests/db/local-seed-owner.test.ts --maxWorkers=2
```

Export `DATABASE_ADMIN_URL` for a disposable test Postgres first. The test
creates its own database, runs the documented seed order twice and reads
`conversation.models` with a synthetic plan route. It asserts both plan models
are offered to the owner, Ada is ineligible, the negative fixtures still
refuse, and no model call is recorded. This proves the offer, not a connected
subscription or a model answer.

### The external party's login

`db:seed` adds another login to the same file, the external party (R4), with
`role: 'external'` (`scripts/local-seed.mjs`, `ensureExternalEntry` and
`seedAgentUser`). Its address is built at seed time rather than written
down, so it is not listed above. Read it from the file.

The seed writes this entry only when the file does not already have one. When
it writes one, it generates a new password and sets that user's password in
GoTrue to match. So if the file has no external entry, for example because
`auth:seed` rewrote it, re-seeding resets the external party's password in
GoTrue. Anyone else who signs in as that user against the same GoTrue then
holds a stale password. The agents in `.local/synthetic-agents.json` are
treated the same way: every seed sets each GoTrue user's password to the
file's. If your stack shares an identity service with another checkout, copy
that checkout's existing external entry into your
`.local/synthetic-users.json`, and its `.local/synthetic-agents.json`, before
you run `db:seed`.

## Verify it

```
corepack pnpm verify:slice
```

It signs in through the local GoTrue and walks create, start, complete, reopen
and edit over HTTP. Then it tries the refusals: a foreign business, a
fabricated id, a login with no membership, a replayed operation identity, a
stale revision, writes to protected and system fields, and a body carrying an
actor and a business that reach nothing. It prints one line per case with the
status and the code it observed. A case that cannot run prints `unrun` with
its reason.

```
mkdir -p .local/evidence/browser
SHOT_DIR="$PWD/.local/evidence/browser" DOCKER_BIN="$(command -v docker)" \
  corepack pnpm verify:browser
```

`SHOT_DIR` is where the screenshots and `RESULTS.md` are written. Unset, it
defaults to `.local/evidence/browser` inside this checkout, and the harness
creates the directory (`SHOTS` in `tests/browser/harness.mjs`). `DOCKER_BIN`
defaults to `/usr/local/bin/docker`, which is not where every installation puts
it. `WEB_URL` and `API_URL` are required: the harness has no default address,
so a run cannot reach the live pair by forgetting one, and it refuses a port
another live browser run holds (`.local/ports/<port>.lock`).
`node tests/browser/keyboard-and-widths.mjs` reads only `SHOT_DIR` and
`WEB_URL` of the four, and refuses to run without `WEB_URL`.

The command drives the browser acceptance cases through Playwright against the
running application, so start the database, the identity service, the API and
the web server first. The N6 revocation cases (a grant revoked underneath a live
session, and an older in-flight response that cannot restore it) are part of
that command. `tests/browser/slice-acceptance.mjs` runs them through
`cases-n6-n7.mjs`, which hands on the fence in `n6-fenced-revocation.mjs` over
the cases in `n6-revocation.mjs`. Run `node tests/browser/keyboard-and-widths.mjs`
separately to check keyboard paths and capture pages at different widths.
Running `node tests/browser/n6-revocation.mjs` alone revokes a grant that the
caller normally restores; run `corepack pnpm db:seed` afterwards.

Under Appearance in Settings, choose Light, Dark or System. System follows
`prefers-color-scheme`. The visual checks capture pages in light and dark.
A matching page title alone cannot show whether the data loaded. The following
test opens the website sections, brand voice, references, legal documents and
session settings with the same made-up answers, without a server.

```
corepack pnpm exec vitest run --maxWorkers=1 tests/web/visual-page-reads.test.tsx
```

```
corepack pnpm build
```

This builds the web bundle into `apps/web/dist` by running that application's
own `vite build`, and names every workspace directory it does not build. The
API has no build step, and `packages/ui` and `packages/core-records` are
compiled into the web bundle from source. The build packages nothing and
deploys nothing.

```
corepack pnpm check
```

This is the whole blocking gate, tests included. The test suite needs
`DATABASE_URL` and `DATABASE_ADMIN_URL` exported. The public-content step reads
the staged tree, so stage your changes before running it.

## Pickup and debugging

How to find the code that is wrong, and how to write a report the next person
can act on.

### How a request travels

The screen calls the shared operation client in
`apps/web/src/operations/client.ts`, which posts to
`/api/b/<business-key>/<command path>` with the session's token and nothing
else identifying the caller. The API in `apps/api/app.ts` resolves that token
to a verified subject and then to a session through
`packages/core-records/src/identity/login-resolution.ts`, so who you are is
what the token says, never what the body claims. [AUTHORITY.md](AUTHORITY.md)
has the three credentials and what each confers. The route itself is derived
from `COMMAND_SURFACE` in `packages/core-wire/src/surface.ts`, so a
command with no declaration has no route, and a read is a declaration with
`kind: 'read'`. On the person prefix a read carries no `operationId` and no
`expectedRevision` ([API.md](API.md)). On the agent prefix every call, reads
included, carries an `operationId`, because the agent envelope refuses one
without it (`runAgentCommand` in
`packages/core-commands/src/commands/agent-envelope.ts`). The handler prepares
and applies the write against the fixed-slot records in
`packages/core-records/src/records/`. On the proposal and decision path it
writes against `packages/core-runtime/` instead
([DATA.md](DATA.md), [RUNTIME.md](RUNTIME.md)). All of it commits inside one
tenancy transaction opened by `withSession`. It sets the business on the
connection and checks the grant in the same transaction as the write, so a
revoked grant bites on the next call.

### Before you restart anything

When the slice "does not work", the process answering is usually not the one
you think you are editing. Check three things in this order.

```sh
curl -s http://127.0.0.1:8790/api/health   # is anything answering, and is the database reachable
lsof -nP -iTCP:8790 -sTCP:LISTEN           # which process is actually listening
lsof -nP -iTCP:5190 -sTCP:LISTEN           # and the web server

api_pid=$(lsof -nP -iTCP:8790 -sTCP:LISTEN -t)
lsof -a -p "$api_pid" -d cwd -Fn           # which checkout that process is serving
```

`/api/health` runs a statement and answers `200` with `database: "reachable"`
or `503` with the reason, and it reports whether the read half of the surface
is mounted. It does not say which checkout the process was started from, and
neither does starting the API again. `scripts/local/api-up.sh` checks
`/api/health` first and exits `0` with "something is already answering" when it
gets a reply, so a successful `pnpm api:up` is not evidence that your code is
being served. The listener's working directory settles it. `-t` gives the pid
on its own, and the last `lsof` prints that process's directory on a
line beginning with `n`, on both macOS and Linux. If it is not the checkout you
are editing, you are reading one tree and testing another.

### Stopping what you started

Several stacks can run on one machine at the same time, and their API processes
look alike. On 23 September a cleanup with `pkill -f apps/api/server.ts`
matched a shared API that other people were using, and stopped it
([TRAPS.md](../TRAPS.md)). So:

- When you start a process, record its PID. After a backgrounded command, that
  is `$!`. For a listener, use `lsof -nP -iTCP:<port> -sTCP:LISTEN -t` on your
  own port.
- Before you stop it, confirm it is still yours:
  `lsof -a -p <pid> -d cwd -Fn` prints its working directory.
- Stop it with `kill <pid>`. Never use `pkill`, `killall` or any other
  pattern-based kill, and never stop a listener on a port you did not start.

### Where the output goes

`pnpm api:up` and `pnpm web:up` both run in the foreground and print to the
terminal you started them in. Neither writes a log file and neither writes a
pid file. If you want a detached process, you choose the redirection and the
pid file, and no other file in this repository will know where you put them.
The web server prints its three addresses on start. The API prints the one it
is listening on.

### The four kinds of verification

They prove different things and fail for different reasons. The usual mistake
is to run the slowest one first.

| Kind                 | Command                                                                                                                                                                                                  | Needs                                                                                                                                                                                    | Notes                                                                                                                                                              |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Mounted web tests    | `corepack pnpm exec vitest run tests/surfaces`                                                                                                                                                           | Nothing running                                                                                                                                                                          | Screens under jsdom, in about a second. The first thing to run.                                                                                                    |
| HTTP                 | `corepack pnpm verify:slice`                                                                                                                                                                             | Database, GoTrue, API                                                                                                                                                                    | Signs in for real and walks the create/start/complete path and the refusals. One line per case; `unrun` with a reason for a case that cannot run.                  |
| Browser              | `mkdir -p .local/evidence/browser && SHOT_DIR="$PWD/.local/evidence/browser" DOCKER_BIN="$(command -v docker)" WEB_URL=http://127.0.0.1:5190 API_URL=http://127.0.0.1:8790 corepack pnpm verify:browser` | The whole stack, plus Playwright's Chromium downloaded                                                                                                                                   | Has side effects, below.                                                                                                                                           |
| Database conformance | `corepack pnpm db:conformance`                                                                                                                                                                           | Docker, and both database URLs exported: `set -a; . ./.local/db.env; set +a` puts `DATABASE_URL` and `DATABASE_ADMIN_URL` in the environment ([DATA.md](DATA.md#roles-and-the-two-urls)) | Runs the suites named in `tests/db/named-suites.json` and fails a run in which one skipped. [What each of its two jobs proves](../agents/database-conformance.md). |

`chromium.launch()` in `tests/browser/slice-acceptance.mjs` needs a browser on
disk, and installing the `playwright` package does not fetch one. Run
`corepack pnpm exec playwright install chromium` once.

The browser command is the one to be careful with. It restarts the API and the
Postgres container, and the N6 cases issue a live grant and revoke it again, so
it changes the state of the running stack while it runs. Two of them at once
would fight over the same containers and the same port. On a shared run, the
browser suite gets one slot at a time, and whoever is coordinating the run
hands that slot out. The standalone N6 harness needs a reseed afterwards
([Verify it](#verify-it)).

`corepack pnpm verify:restart-legs` runs the W06 (b) browser rows after a real
API and Postgres restart on a lane's own stack. It needs
`RESTART_LEGS_PG_CONTAINER`, `WEB_URL`, `API_URL`, and `DATABASE_URL` and
`DATABASE_ADMIN_URL` exported for that container. It refuses to start unless
both database URLs are set, avoid 54390 to 54392, and use the port the named
container publishes. Evidence goes to `.local/restart-legs-browser/<stamp>/`,
or to `SHOT_DIR` when set. It holds `restart-legs-cases.jsonl` (one row per
line as recorded), `MANIFEST.json` (rows and exit status) and screenshots. It
exits 0 only when RL0 and RL-a to RL-d all pass.

`corepack pnpm verify:journey` is the one command over the whole slice
(T4b1). It refuses an occupied or another stack's port, and a pinned Postgres
image that is not already on this machine, before it starts anything; it never
pulls. Then it starts that image as a container of its own, migrates it,
serves the API and the web app on its own ports (`--pg-port`, `--api-port`,
`--web-port`; defaults 54430, 8830, 5230), and prints one line per case: the
served identity at the start and the end, the whole journey through the app's
own client and again through one command-line process per call with the facts
compared (`journey_twice_same_facts`), the separation between two businesses,
the live update within 2 s, every declaration through the command line, a full
API and Postgres restart read back and replayed, T3d2's restart legs, the
named suites, one verdict per protected component (domain model, tenancy
wrapper, migrations, gate engine) read from that same run's conformance output,
the built web bundle searched for any fixture selector
(`tests/ci/fixture-bundle.ts`), and the worker's module graph checked for a
database driver. A case this base cannot run prints `unrun` with its reason. Any
line that is not `pass` fails the command. It then prints the budgets of the
specification's section 10.2, each measured with a pass or fail beside it and
never re-set (a missed budget does not fail the command), and writes the
evidence bundle, `bundle.json` and `bundle.md`: the revision, the environment,
every case line, the approval the journey applied (the digest of the decision
row's exact payload, its identifiers shown), the budgets with the machine's load
beside each, the crash points the restart legs recorded and the open completion
items with their owner. Whatever a person wrote (a note, a body, a title) is
carried only as a digest (`scripts/local/journey-withhold.ts`): the approval
shows its identifiers and withholds the rest, and a case line's detail, being
free text, is carried as its digest alone: no word in it is safe for how it is
spelled. Beside it the bundle shows only the facts the command's own code typed
for that case (an owner, a pull request, a time, a tree hash). The full detail
stays in `cases.jsonl` beside the bundle, where the digest finds it. The end-to-end budget is timed only when
the journey ran to its end. A run with no decision writes no bundle, and nothing
in it claims acceptance. The
database is kept for inspection unless `--remove`, and the last line says how
to remove it. Evidence goes to `.local/journey/<stamp>/` (`cases.jsonl`, the
run's stderr, `bundle.json`, `bundle.md`). `--only journey` skips the restart
legs and the named suites, and says so as `unrun`.

`corepack pnpm verify:journey --self-test` is the command proving itself
(T4e, `every_invariant_bites`). On its own Postgres, instead of the journey,
it runs `tests/ci/self-test/run.ts`: on a scratch branch in a disposable
worktree under `.local/self-test/`, it first runs every check unmutated, which
must be green, then deletes the newest migration (the migration check must name
it), declares an operation no handler serves (the isolation matrix, run on T4a's
two clients with one record grant each in both businesses, must fail),
adds a route with no screen, a duplicate route id and a changed pinned-mockup
byte (the route registry check, the typecheck's TS1117 and T4c's mockup pin
must each fail, told apart by name), and reverts each T2 and T3 part, T2a to
T3f, and reruns its named invariant, which must go red (`T4-N4`), as must
every crossing the part declares (`crossings`: its business, client and person
cases); one green, absent or skipped fails the line. A part listed with
`knownUnproven` is UNPROVEN, and the run fails unless exactly the listed parts
are; none is listed since #191 and #192. T4a to T4d
are test tooling: each is proven by its own planted-mutation cases, named on
its `T4-P` line, which plant the fault and assert the failure. The parts, their
invariants, their commits, their crossings and the planted cases are catalogued
in `tests/ci/self-test/parts.json`.
A mutation that changed nothing, a run in which nothing executed, and a check
that stayed green each fail the command by name; the last line,
`every_invariant_bites`, lists them, and fails unless every unmutated control
and every mutation holds a line of its own name, so a copy of one never stands
in for another. The worktree and its branch are removed at
the end.

`corepack pnpm check` is the blocking gate, not a fifth kind. It runs the
tooling checks and the test suite together, needs `DATABASE_URL` and
`DATABASE_ADMIN_URL` exported, and reads the staged tree for its public-content
step.

### The optional local-run pointer

A checkout may carry an ignored `.local/run-context.json`. When it exists it
holds pointers and nothing else:

| Key                    | Meaning                                             |
| ---------------------- | --------------------------------------------------- |
| `goal_key`             | The identifier of the run this checkout belongs to. |
| `run_root`             | The directory holding that run's private state.     |
| `integration_worktree` | The checkout the run integrates into.               |
| `integration_branch`   | The branch in it.                                   |
| `state_entry`          | The file in `run_root` to read first.               |

It points to a coordinator's live state held outside this repository, and it
carries no status, no results and no credentials. If it is absent, there is no
local-run metadata here. Its presence or absence says nothing about
completion. If the file is present and the directory it names is not, the
pointer is stale. Say so in your report
instead of guessing what it meant.

### Reporting a bug or handing back evidence

[Model roles](../agents/model-roles.md#fresh-context-and-handoff) states what a
written handback carries. Meet that list before you hand anything back: the
exact HEAD and the dirty diff or a manifest, the command you ran, the failing
case or refusal code, expected against actual, the relevant logs with secrets
removed, where you put the evidence, and what you are still unsure of. Without
the head, nobody can reconstruct the tree the report is about.

Secrets live in `.local/`, which is gitignored for that reason: `db.env`,
`auth.env`, `synthetic-users.json`, `synthetic-agents.json`, `gate.env` and
`delegation.env`. A log pasted into a report goes through the same filter. It
carries no generated password, no GoTrue secret, no signing key and no
credential key.

## A note on the dev server

`pnpm web:up` runs Vite's dev server, which serves files as well as the
application. Every path under the workspace root is reachable through its
`/@fs/` prefix, which is how a source import of `packages/ui` works.

On 23 September a probe of the running server asked for
`/@fs/<worktree>/.local/db.env` and got 200 with the file's real content, and
the same for `.local/auth.env` and `.local/synthetic-users.json`. The generated
database password, the GoTrue secret and every synthetic login were readable by
anything that could reach the port. The server binds to `127.0.0.1`, so that
meant one machine's own loopback, not the network. That is why this counts as
a gap, not an incident.

`apps/web/vite.config.ts` now sets `server.fs.deny` over `**/.local/**` and
`**/*.local`. That setting replaces Vite's default list, so the config repeats
those defaults beside the two new patterns. The three paths now answer 403. A
source import such as `/@fs/<worktree>/apps/web/src/main.tsx` still answers
200, and so does `packages/ui/src/index.ts`.

This has two limits. A dev server is for one person's machine on loopback, so
do not put one on an address other people can reach, whatever it denies. It
also constrains this server only. The API on its own port and anything else
the start sequence runs are outside it.

## Limitations

- **Not deployed, not released.** No installer, no image, no published package,
  no hosted service. The L1 to L6 sequence is not complete.
- **Width captures are specific to a build.** [WEB.md](WEB.md#known-gaps-against-the-pinned-mockup)
  records the widths checked on 23 September 2026. Check the current Tasks
  board at phone and desktop widths in both themes.
- **An external party cannot be invited from the app.** The product reads a
  real external party's shared record ([AUTHORITY.md, "The external
  party"](AUTHORITY.md#the-external-party-r4)), but no route issues a share.
  The seed enrols one external party. It shares a task with that party only
  when it is rerun with `LOCAL_SEED_SHARE_TASK` naming the task.
- **Reviews are recorded outside this repository.** The slice's review record
  is held with the build run's evidence, not in the tree, and the review of the
  final integrated head is still owed. A green `pnpm check` is not a review and
  does not stand in for one.
- **Local checks prove local behaviour only.** Nothing here is evidence about a
  hosted deployment, hosted enforcement, or another machine.

## Compact lists and board destinations

The compact list's Board door carries its admitted person/client intersection,
route, filters and focused comments into the Tasks view at `/tasks/`. Old
`/projects/` links still open Tasks. The aggregate view includes open tasks
across boards and unboarded work. Choosing a board or the unboarded
destination narrows the list. Reading labels and waiting counts describe the
admitted rows, while ranks remain the reader's canonical
ranks. A task target can drop ordinary board search, presets and Review mode
to reveal its row, while retaining the destination's identity and compact
filters. Unknown or out-of-scope targets do not widen the view.

A same-owner refresh withdraws scoped names, rows and counts until authority
is admitted again. Pending reads and transient outages retain unsent editors
and board controls; actual denial clears that custody. The existing refresh
floor covers vocabulary authority and task-tag evidence even while the shared
BOARD stream is healthy. This UI capability is a separate cut from the
backend aggregate read contract.
