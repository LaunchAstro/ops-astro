# Staging

Staging is a separate, isolated copy of the system on the installation's own
production machine (ticket S0-1). This folder is its definition, and nothing
here deploys it: the first deploy is S0-6, once S0-2's alerts reach the owner.

`compose.json` is a Docker Compose file written as JSON, so the CI tests read
it without a YAML parser. It holds what staging runs on the machine: the
backup store (Postgres, on the same major as production's managed
database, 17) and the worker unit (the worker and its forwarder). Staging's
database and sign-in are its Supabase project, and the web app and API are on
Vercel (the Vercel re-plan), so neither has a container here. `x-ops-astro`
names what other scripts read: the prefix every staging name carries, the
production major and the artefact the promotion step selects.

Everything staging owns is named `ops-astro-staging*`: containers, network
and volume. Every credential is a `${STAGING_*}` placeholder, and Compose
refuses to start with one unset. The values and the machine's layout (ports,
service names, data paths) live in the private staging runbook, never in this
repository.

## Containment and limits

Staging shares a machine with live services, so it is confined (ticket S0-1,
`S0-1 containment` and `S0-1 resource limits` in
`tests/ci/staging-containment.test.ts`):

- Every service sits on the `staging` network, which is internal, with no
  gateway (isolated gateway mode) and no IPv6. It has no route out and no
  address on the machine, so nothing inside can reach the machine, its other
  containers, the cloud metadata address, private addresses or the internet.
  No service publishes a port. Operators reach staging through its own network
  only: `docker compose exec`, or a one-off `docker compose run` for the
  runbook's seed and migrate steps.
- No service mounts a path from the machine, reads an env file or secret from
  it, joins the host's network or namespaces, or gains a capability. Every
  root filesystem is read-only.
- Each service has a CPU share, a memory limit with no swap beyond it, a
  process limit and rotated logs (three files of 10 MB). The only places a
  service can write are sized tmpfs mounts inside its memory limit, so staging
  cannot fill the machine's disk.
- The backup dump and every reach of the store run in throwaway containers
  that are removed when they end (`scripts/ops/container-run.mjs`). Their
  login goes in by environment name, so Docker holds it in that container's
  settings while it runs; the machine's Docker daemon runs without debug
  logging, which would write it to the daemon's log. A create the daemon
  finishes after the run has removed its container by name (one stalled for
  over 20 seconds under a stop, or one whose answer docker lost) can leave
  one such container made but never started. A run whose container docker
  will not remove fails, naming it (the backup records stage `container`).
  A removal docker answers is already in progress counts as gone; if the
  daemon's own removal then fails, docker keeps the container, dead, with its
  login. The runbook lists any of these, in any state, by the run containers'
  own names, never staging's services, with
  `docker ps --all --filter 'name=^ops-astro-staging-(store|backup)-[0-9a-f]{16}$'`
  and removes each with `docker rm --force --volumes`, as the code does, so
  the image's empty data volume goes too.
- The store logins (`BACKUP_STORE_URL`, `BACKUP_RETENTION_URL`,
  `RESTORE_STORE_URL`) are read as exactly
  `postgres://user:password@host[:port]/database[?sslmode=...]`, and must
  read back from the URL parser as written: percent-encode the user, the
  password and the database name (`encodeURIComponent`), or the reach refuses the address.

The staging worker and its outbox forwarder (`worker`, `forwarder`) are one
unit: the same pinned Node image, running the checkout the runbook copies into
the read-only volume `ops-astro-staging-app`. Starting the forwarder starts the
worker, and production's stop names the pair. The worker holds no database.

The worker holds the agent's own login, never a bearer: `STAGING_WORKER_EMAIL`
and `STAGING_WORKER_PASSWORD` from custody (`OPS_ASTRO_EMAIL`,
`OPS_ASTRO_PASSWORD`), the sign-in service's address `STAGING_GOTRUE_URL`
(`OPS_ASTRO_GOTRUE_URL`) and its publishable key `STAGING_PUBLISHABLE_KEY`
(`SUPABASE_PUBLISHABLE_KEY`). It signs in itself and signs in again before
each token expires, and once more on `AUTH_SESSION_EXPIRED`.
`STAGING_WORKER_DELEGATION` (`OPS_ASTRO_DELEGATION`) is the delegation a
`task.pickup` returned for the task it proposes on, used for that one proposal
only; work it applies it picks up itself, and keeps alive with
`task.heartbeat` only while it holds it. After 10 passes in a row refused its
sign-in or its delegation, the worker exits 1 with one line naming the
setting, so Compose shows it restarting instead of a quiet `Up`.

Staging's one way out is two egress hops of the same image and a script of
ours (`scripts/ops/egress.mjs`, `S0-1 egress allow-list` in
`tests/ci/staging-egress.test.ts`). `egress` sits on `staging` and answers
there for exactly five host names:

- the API, taken from the worker's own address, `OPS_ASTRO_API_URL`, set from
  `STAGING_WEB_URL` (the relay refuses to start unless its API alias,
  `STAGING_EGRESS_API_HOST`, is that host);
- the pooler's host and port (`STAGING_EGRESS_POOLER_HOST`,
  `STAGING_EGRESS_POOLER_PORT`);
- the watcher's heartbeat host (`STAGING_EGRESS_HEARTBEAT_HOST`);
- the error sink's host (`STAGING_EGRESS_SINK_HOST`);
- the sign-in service's host (`STAGING_EGRESS_AUTH_HOST`), where the worker
  signs in.

The relay holds host names and a port only, never a credential. The worker,
the forwarder and the backup run refuse to start when an address of theirs is
not on its listed host, or when the egress setting for an address they have is
unset, so the backup's env must set `OPS_EGRESS_POOLER_HOST` and
`OPS_EGRESS_POOLER_PORT`. The relay picks the destination from the TLS hello's
server name on 443, or from the pooler's port. It hands the bytes over an
internal link to `egress-out`, the one service on a routed network (`egress`),
which checks the list again. Neither hop ends TLS, so the worker and the
forwarder still check each host's own certificate. The backup dump and the
upkeep purge require TLS at the mode their address names: `sslmode=require`,
as `staging-logins.mjs` writes it, encrypts without checking the pooler's
certificate. `verify-full` would check it, but their throwaway containers
hold no root certificate yet (no mount, no `PGSSLROOTCERT`), so an address
that asks for it fails to connect. Anything else is closed with
nothing sent on.

Staging's database holds made-up data only (`S0-1 no production data`).
`scripts/local-seed.mjs` decides from what it installed itself, never from a
tenant's rows (`scripts/ops/made-up-only.ts`). Before its first write it puts a
guard on every tenant table and on `auth.users`, and at the end it marks the
database. After that, any of these is noted and the seed refuses the database:
a write by the owner or a superuser that the seed did not make (a restore or a
hand-loaded file, say), a sign-in outside `.local`, or a guard switched off.
Writes through the application pass, since they are what people type on
staging. A new database is one whose tenant tables have never held a row, and
a person confirms it once with `LOCAL_SEED_MADE_UP=confirm`.

A marked database that was migrated with a data change, or refused for any
reason, starts again empty through the staging reset,
`node scripts/ops/staging-reset.mjs` (empty, migrate, seed). The reset refuses
a database or sign-in address whose Supabase project reference is not
staging's, or is production's. It refuses any database host but staging's own
direct host or Supabase's Sydney pooler, whatever the login says. It takes no
file, so a backup is never its input. It makes the made-up sign-ins through
the admin API, confirmed, so no mail is sent. It seeds the made-up operator
that staging's own gate checks, and writes the operating business once. The
passwords and keys go to a new owner-only folder, `OPS_SEED_DIR`, for the
password manager. The reset runs outside the operator gate, because the first
reset makes the operator, and only with staging's migration login and service
key. Each run appends a record to `OPS_ASTRO_DEPLOYMENTS` that names no
setting's value.

Backups are never restored into staging: the restore drill takes no target and
restores only into a throwaway container of its own. The container stops and
is removed when the drill ends, however it ends: a pass, a failed step, a stop
or a kill (`scripts/ops/drill-restore.mjs`, the lifeline).

### How a migrate window drains

The window opens with the planned maintenance page,
`scripts/ops/web-deploy.mjs --maintenance --version <id> --artefacts <store>`,
naming the version that takes it off, so staging is never left on the page by
a deploy that cannot run (#1985).

The migrations and the reset refuse while any other session is connected. To
drain staging's database, detach the API's alias so no request reaches the
function, stop the M5 unit's worker and forwarder (each holds a session of its
own), then wait about a minute. The function keeps no session open once
idle: its runtime pool, its reconciliation pass's connection, its outbox and
its lookup login each close a connection after 20 seconds without a statement
(`RUNTIME_IDLE_SECONDS`, #1530). A session still connected after that is not
one the wait covers: read `pg_stat_activity` for its login and its last
statement before anything else. Ending it with `pg_terminate_backend` is the
last resort, and the run's record says so.

The dump from Supabase's pooler leaves out `auth`. On hosted Supabase that
schema belongs to the platform, and staging's owner may use it but may not
grant it. No platform role is granted to the backup identity, because each one
would give it far more than reads. The sign-ins stay in Supabase's own project
backup, and the reset makes staging's made-up sign-ins again. The drill passes
without `auth`. Migration `20261006140500` stops if the backup identity cannot
read a schema the dump names that is ours to grant, or a table in that schema
(#999).

The backup store is a database server of its own, `backups`
(`ops-astro-staging-backups`), on staging's internal network with no port on
the machine. Its data is on `ops-astro-staging-backups-data`, the one
persistent volume staging has, so backups and drill receipts outlive a
restart. S0-1's disk row names that volume as its only exception, and the
store bounds it itself (`S0-3 store bounded`). The store's admin makes it with
`backup-store.sql` and then each numbered `backup-store-upgrade-<n>.sql` in
order; a store made earlier runs the upgrades it has not had. Each is safe to
run again, and each rule lives in one of these files only.

The restore drill is a person's act under `operations:manage`, asked of the
operator gate before anything else, like staging preparation and the promotion.
Each drill it runs, passed or failed, leaves a receipt in the backup store
(`backups.drills`: time, outcome, stage, majors, table count, stage timings
and the operator; no record data, key, credential, fingerprint or path) and a
line in the operator's record folder. The receipt names the date of the last
tested restore. A pass the store took also stamps that date on staging's
database (`ops.last_tested_restore`, migration 0070), where the operations
view reads it; a failed drill stamps nothing. The daily upkeep job
(`backup.mjs expire`) pings the restore heartbeat only while a drill passed
within `backups.settings.restore_days` (35 to start). Once none has, the
watcher mails the owner and the second operator that the restore drill is out
of date. The same job deletes second-factor codes recorded and hook message
claims made more than 24 hours ago from staging's database (migrations
20261002105957 and 20261114112200, `ops.expire_second_factor_codes()` and
`ops.expire_auth_hook_messages()`) as `ops_astro_upkeep`, over
`DATABASE_UPKEEP_URL` in its env file: the login that
`staging-logins.mjs after-reset` writes, leaving by the pooler the relay lists
(`OPS_EGRESS_POOLER_HOST`, `OPS_EGRESS_POOLER_PORT`). The job's record
says how many went as `secondFactorCodes`, the claims as its `hookMessages`;
unset, it says `not set`, and a
failed purge is recorded there without stopping the backup expiry or the ping.

A drill can also run on a host with no route to the store (the runbook's
clean-host leg), under the same gate. Every drill mode acts for the
installation's operating business alone. That business is the one row the
installation wrote into `ops.operating_business` (migration 0045), read in the
same transaction and on the same database as the grant check, so no value or
database address the caller sets replaces it. The store checks the same
appointment again before it hands out a byte
(`backups.read_latest(person, business)`), and again before each part
(`backups.read_part`), so a login no longer appointed reads no further. The
backup is the whole database, so another business's manager is refused and
learns nothing. An export and a drill from the store also ask the gate again
before each step with the store, so an operator whose sign-in ended or whose
`operations:manage` was revoked part way reads and records nothing more.

Those gate checks run in the operator's own command, and the store cannot see
a sign-in, so each part is read in two steps (`backup-store-upgrade-3.sql`).
`backups.read_part` hands the part out sealed under a key of its own and logs
nothing. The command asks the gate again, and only then calls
`backups.release_part`, which hands out that key once, to the login that read
the part, within ten minutes of the read, and logs the part's read. A sign-in
that ends before that ask leaves the command with nothing it can open, and it
keeps nothing. The operator's grant is held from that ask until the key
arrives, so a revocation of it cannot land in between. A sign-in that ends in
that moment is not held: the store cannot see it, so it still hands out the
key and logs the part's read. The ask after the key then refuses the part
and the command keeps nothing.

A revoked operator could still reach the store with their store login without
this command at all. The store's own authority is `backups.appointed`, checked
inside `backups.read_part` and `backups.release_part`. So to end an operator's
backup access, the store's admin deletes that operator's `backups.appointed`
row and drops their store login; the next part or key they ask for is
refused.

The carried drill takes three commands:

1. On the machine, `restore-drill.mjs --export <file>` writes the newest
   sealed backup and its facts beside it: the store's id for it, its time,
   size and recorded digest. It never writes the key, and no step prints the
   digest.
2. On the other host, `--drill --archive <file>` checks the file against that
   digest, then opens it with the operator's own copy of the key. It keeps and
   prints a receipt that says it ran on a carried archive and reads `pending`,
   because it is not a passed drill yet.
3. On the machine, `--record <receipt> --archive <file>` computes the digest
   again from the file. It hands the digest, the archive's id and the business
   to the store as bound parameters (`backups.record_carried_drill`).

The receipt names the store's own id for the archive its drill restored, and
`--record` refuses it with any other archive, even one taken at the same time.
The store takes the record once, for the operator who ran it, in the business
it ran in. It takes it only for the very archive (by its id) it handed out to
the same login, and only with the digest it recorded, so an archive swapped on
the way is refused.

A passed drill, on the machine or carried, is the appointed operator's own
attestation that they ran the real restore on a clean throwaway host. No value
in a dump can prove it, since the key holder reads every value in one without
restoring anything. So the store takes a pass only through the store login the
installation appointed as that person (`backups.appointed`), in the operating
business (`backups.installation`). The store's admin writes both at
installation. The restore command admits the same person only after it
verifies their sign-in there. The restore identity alone records a failed
drill, never a pass.

Before staging is prepared, and again after, the owner runs
`scripts/ops/service-report.mjs` on the machine:

```sh
node scripts/ops/service-report.mjs snapshot > before.json
# exit 2 here: stop, prepare nothing, and read the error it printed
# prepare staging, as the runbook says
node scripts/ops/service-report.mjs snapshot > after.json
node scripts/ops/service-report.mjs compare before.json after.json
```

It exits 1 when a live service stopped, restarted, vanished, moved port or
was reconfigured, and 0 when all are unchanged (`S0-1 services unchanged`).
A snapshot that cannot be taken exits 2 with Docker's or launchd's own error
and prints nothing. Stop there: compare refuses the empty file the redirect
leaves, but only after staging was prepared without a before.

## The deploy

`scripts/ops/deploy.mjs --version <id> --artefacts <store>` deploys a stored
build to staging (ticket S0-6). It is a person's act under
`operations:manage` in the installation's operating business (the services
are the installation's, not one business's), asked of the operator gate before
anything else. It takes the artefact the store holds for
that version, checked as the promotion checks it, and never builds the
product. Before anything starts, staging's database (`DATABASE_ADMIN_URL`)
must pass the made-up-only preflight, and any sign it finds refuses the
deploy.

The deploy builds no image: the app and API run on Vercel and deploy only
through `web-deploy.mjs` (below). Compose starts the M5's unit (worker,
forwarder, backup store, egress), and every service is named by a digest with
a row in `docs/supply-chain-pins.md`. The deploy refuses a service Compose
could build or pull another way (`S0-6 image pins`). After Compose is up, each
container must be on the image it was named by.

The deploy takes the service report's snapshot before and after, and a live
service that stopped, restarted or changed fails it (`S0-6 services
unchanged`). Only a deploy that passes both writes `deploy recorded` to the
operator's record folder: the version and the artefact.

The forwarder sends every error and alert with its own `OPS_RELEASE`, never
the release an API instance wrote (`rebuiltError`). So at each deploy, set
`STAGING_RELEASE` to the build stamp of the version deployed, the `<id>` given
to `--version` (the `build` in the artefact's `build.json`), before
`deploy.mjs` starts Compose. A unit left on an earlier stamp names the wrong
build on every alert (#1787). The Vercel function reads no release setting.

The web app goes to Vercel with `scripts/ops/web-deploy.mjs --version <id>
--artefacts <store>` (the Vercel re-plan, step 4), beside the deploy above.
The same gate comes first, and the same stored build output and preflight are
checked. The output is copied into a folder of its own and checked again
there. It runs `vercel deploy --prebuilt --prod` under the person's own Vercel
sign-in, into the project that `VERCEL_ORG_ID` and `VERCEL_PROJECT_ID` name,
and hands the CLI nothing else from the environment. It refuses to run with
`VERCEL_TOKEN` set. Then it asks `vercel inspect` about the deployment it
made, which must report that same deployment `READY` on `production`. Before
it asks Vercel, the sign-in server at `GOTRUE_URL` must report its version on
`/health` with `SUPABASE_PUBLISHABLE_KEY` as its key, a setting refused up
front when unset: no version,
no deploy. Only a deployment read back that way writes `deploy recorded`: the
version, the artefact, the digest, the deployment's own address, the region,
the function runtime and the sign-in server's version. The region is `syd1`,
the built output's own declaration, which `buildOutputProblems` holds every
function to before the deploy. It is not a region Vercel reports. The folder,
`.vercel` included, is removed either way.

The sign-in server's own MFA endpoints take the app's bearer directly, so
`scripts/local/auth-up.sh` gives the local one two settings: once a login
has a verified factor, a new enrolment is refused
(`GOTRUE_MFA_MAX_VERIFIED_FACTORS=1`), and a tighter MFA challenge and
verify rate (`GOTRUE_MFA_RATE_LIMIT_CHALLENGE_AND_VERIFY=5`). The limit is
checked only at enrolment, so factors enrolled before any is verified can
each be verified later; #300 reconciles what the provider holds against the
record. The rate counts per address, and only with a forwarded-address
setting, which the local one lacks, so locally it counts nothing; where it
counts, its fixed burst of 30 a minute is far looser than the app's five
wrong codes in fifteen minutes. That lockout guards only the app's own
route: a code sent to the sign-in server's verify endpoint with the bearer
passes it. Hosted staging and production sign in through a hosted Supabase
project, whose settings name the enrolled-factor limit but neither of these
two, so the hosted half, the direct verify path included, is a Supabase
support request or an accepted gap, decided at the owner sitting. Nothing
here changes hosted settings. The enrolled-factor limit stays at its default
until #300 (ruled 1 October): a code the provider accepts and the record refuses leaves a
verified factor there, and a limit would block that person's next
enrolment until it is reconciled.

`scripts/ops/web-deploy.mjs --maintenance`, behind the same gate, puts the
maintenance page on the main address the same way (`maintenance recorded`)
without asking the database: one static page for every path, nothing that
runs. Deploying a version again takes it off. The planned form,
`--maintenance --version <id> --artefacts <store>`, names that version and
runs its deploy up to Vercel (the settings, the artefact and its digest, the
preflight, the sign-in server's version, the copy checked again, and the
operator's held grant); the page goes up only if all pass, and a refusal
deploys nothing. The bare form is for an incident and says it
checked no deploy. The page answers 200, so the
watcher's web check stays green; its keyword check on the page's marker
(`alerts.mjs plan`, watch `maintenance`) alerts while it is up.

The promotion migrates only with production's worker stopped, so a person
stops it first with `scripts/ops/stop-production.mjs`. It asks the operator
gate before anything else, for `operations:manage` in the installation's
operating business, as the deploy does, then stops the containers `ops-astro-worker` and
`ops-astro-forwarder` (the worker unit; the forwarder holds a database
session) and records the stop. It takes no argument, so no caller can point it
at another service. Those two names are the one part of production's layout
this repository holds, because a stop with no input has to name its services
itself (`S0-1 gated stop`). The web app and sign-in are not on the machine.

Production's link (`promote.mjs --current`) points at a copy of the staged
artefact, beside the link under `served/`, named by its digest (#497), so a
later write to the store does not change what is served. That holds inside one
trust boundary: root and the user who runs the promotion. Whoever can write a
folder on the path to the link can swap the folder under it, so the promotion
checks every folder from the link's up to `/` and refuses unless each is a real
folder (not a link), owned by root or the promoting user, with no group or
other write and no sticky bit. Name the link by its real path, under folders
only you and root can write: never under `/tmp`, a shared store or a folder
reached through a link. The check reads owners and mode bits only, so it
cannot see write granted another way: keep the path free of any ACL that
grants write, and off network shares and volumes that ignore ownership, and
set no file flag (`uchg`, `uappnd` or their system forms) on the link's
folder, the link or `<link>.promoting`, or the swap fails after the
migration.

Each promotion copies the artefact afresh, folders 0755 and files 0644 whatever
the promoter's umask, and replaces anything already at that digest's name, so
an earlier copy's modes or files are never served. The services read the copy
as another user: every folder from `/` down to the link's folder must let them
search it. The promotion does not know the services' user, so it does not
check that; a folder they cannot search fails at their start.

`served/` itself is set to 0755 on every promotion, and the copies' files are
0644, so every local user can read a release: keep secrets out of release
outputs. Run one promotion at a time. Two at once can move each other's copy
aside, and a copy that cannot take its name whose earlier copy then cannot go
back loses that earlier copy; either way the services fail at their start,
never serving bytes the promotion did not check.

## Alerts

Nothing deploys before the alerts reach the owner (ticket S0-2). The watcher
(UptimeRobot, off the machine) checks each environment's web page and API
health, and its backup, restore, forwarder, worker and error sink heartbeats.
The error sink (GlitchTip) takes the API's errors and its security alerts.

The API on Vercel keeps no count and reaches no sink. It appends each signal
and error to its own database's outbox (`ops.api_events`). The environment's
forwarder (`pnpm forwarder`, on the machine) counts, sends, clears and pings
its heartbeat. Rows it did not handle within an hour are dropped with one
alert.

The API raises repeated failed sign-ins, a burst of cross-scope refusals, a
grant or delegation revoked, and one sign-in reading the answers or the records
of several different clients within an hour, people's and agents' reads alike.
The lines, three clients' answers and five clients' records, stand in
`apps/api/alerts/read-kinds.ts`, each with the stock it was chosen for. A
client's record page shows the answers too, so opening three client records can
raise it by itself. The same sign-in raises it at most once a day for each of the
two, so look at the first one the same day; `docs/local/DATA.md` says how to find
out who it was. A release with it goes migration first, then the forwarder, then
the API. `scripts/secrets-scan.mjs` raises a failed secret scan, including one
that cannot start. Webhook signature failures (follow-up #147), custody
changes and exports raise theirs once those features exist. Each alert mails
the owner and the second operator at once, from its own mail, in the plain
words of `apps/api/alerts/catalogue.ts`. The addresses are private, set in the
environment at run time:

| Variable                                                   | Read by                                      | Holds                                                                                                                                                                                                                                                        |
| ---------------------------------------------------------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `OPS_ALERT_OWNER_EMAIL`, `OPS_ALERT_SECOND_OPERATOR_EMAIL` | `alerts.mjs plan`                            | the two alert addresses                                                                                                                                                                                                                                      |
| `OPS_ALERT_TEST_EMAIL`                                     | `alerts.mjs plan --test`                     | the test address agreed before case R8's proof                                                                                                                                                                                                               |
| `OPS_WATCH_STAGING_URL`, `OPS_WATCH_PRODUCTION_URL`        | `alerts.mjs plan`                            | the public https addresses watched; production's from the first promotion                                                                                                                                                                                    |
| `OPS_ERROR_SINK_DSN`                                       | the forwarder, `alerts.mjs`, the secret scan | the sink's DSN, at a public https address (a private one is refused, a redirect not followed); never the Vercel function's (it refuses to start beside it)                                                                                                   |
| `OPS_ERROR_SINK_URL`                                       | the API                                      | the sink's web address, the operations view's link (C55); no secret, never the DSN (an address with a user part stops the API)                                                                                                                               |
| `OPS_ENVIRONMENT`                                          | the API, the forwarder, `alerts.mjs test`    | `staging` or `production`                                                                                                                                                                                                                                    |
| `OPS_RELEASE`                                              | the forwarder, `alerts.mjs test`             | the build stamp of the version deployed, the release on every event the sink receives; set at each deploy (above). The Vercel function reads none                                                                                                            |
| `ALERT_SCOPE_KEY`                                          | the API (the Vercel function)                | at least 32 bytes as hex (`openssl rand -hex 32`), one per environment, every instance the same; required once `OPS_ENVIRONMENT` is set                                                                                                                      |
| `RECOVERY_BUSINESS_KEYS`                                   | the API (the Vercel function)                | deployment's business keys, or `none`; the function's recovery (below); unset, the function does not start                                                                                                                                                   |
| `DATABASE_SIGN_IN_URL`                                     | the API (the Vercel function)                | a login that is a member of `ops_astro_sign_in` alone, on the transaction pooler, as `staging-logins.mjs after-reset` writes it; unset, the sign-in steps answer 503 and nobody signs in without a business key                                              |
| `DATABASE_FORWARDER_URL`                                   | `forwarder.mjs`                              | a login that is a member of `ops_astro_forwarder` alone                                                                                                                                                                                                      |
| `OPS_FORWARDER_HEARTBEAT_URL`                              | `forwarder.mjs`                              | the watcher's forwarder heartbeat, pinged after each pass that completed                                                                                                                                                                                     |
| `OPS_WORKER_HEARTBEAT_URL`                                 | the worker                                   | the watcher's worker heartbeat, pinged after each pass the API answered; empty or unset, the worker runs and pings nothing                                                                                                                                   |
| `OPS_SINK_HEARTBEAT_URL`                                   | `forwarder.mjs`                              | the watcher's error sink heartbeat, pinged while the sink's health page answers                                                                                                                                                                              |
| `OPS_BACKUP_HEARTBEAT_URL`                                 | `backup.mjs run`                             | the watcher's backup heartbeat, pinged once a backup is recorded                                                                                                                                                                                             |
| `OPS_RESTORE_HEARTBEAT_URL`                                | `backup.mjs expire`                          | the watcher's restore heartbeat, pinged only while a drill is fresh                                                                                                                                                                                          |
| `DATABASE_UPKEEP_URL`                                      | `backup.mjs expire`                          | a login that is a member of `ops_astro_upkeep` alone, on the pooler the relay lists; never the Vercel function's (it refuses to start beside it)                                                                                                             |
| `DATABASE_TRACE_URL`                                       | `apps/trace-export/main.ts` (M5)             | a login that is a member of `ops_astro_trace` alone, in the trace export's settings file (`docs/local/LANGFUSE.md`)                                                                                                                                          |
| `OPS_HEARTBEAT_EVERY_MS`                                   | the worker, `forwarder.mjs`                  | the least milliseconds between two pings to one heartbeat, so a free watcher's budget holds; a few minutes under the watcher's window (a ping lands up to one pass late), at most a day; staging's compose requires it, and unset elsewhere every pass pings |

`RECOVERY_BUSINESS_KEYS` makes the Vercel function recovery's one owner (the
worker holds no database and sweeps nothing): before the first request each
minute, it sweeps expired leases, replays and reconciles for those businesses,
resolving the keys on `DATABASE_LOOKUP_URL`. The operator sets it with `vercel
env add`; unset or malformed, the function does not start. Each business
passes on its own, so a key that resolves to no business holds up no other.

`node scripts/ops/alerts.mjs plan` prints the checks, each with its name and
its alert message in plain words, and the recipients to set up in both
services (`--test`: all mail to the test address).
`node scripts/ops/alerts.mjs test` sends a test alert through the sink.

## Automation firing in the API process

`AUTOMATION_FIRING` controls the long-running API process entry,
`node apps/api/server.ts`, only. That process starts its occurrence sweeper
only for the exact value `on`. An unset setting, an empty value, `off`, or
any other value keeps it off. The setting is read at startup, so changing it
requires a process restart.

When enabled, the sweeper runs at startup and every minute over the process's
recovered businesses. At startup the process logs exactly one
`api process: automation firing on` or `api process: automation firing off`
line. Shutdown waits for a started sweeper's running pass before closing the
pools.

This setting guards one process entry. The hosted function entry,
`apps/api/function.ts`, starts no occurrence sweeper. A hosted installation
fires scheduled automations through the scheduled occurrence sweep below.

Production firing stays off until A5's runner and custody reviews, owner
sign-in, staging proof, and owner's production go. A1 changes no deployed
setting and grants no switch-on approval.

## The scheduled occurrence sweep

`ops-astro-staging-occurrence-sweep.plist` is a launchd job on the M5 that
runs `node apps/automations/sweep.ts` (`pnpm automations:sweep`) every 60
seconds. One run is one round of the occurrence sweep over staging's
businesses, then it exits. Each business is swept in its own transaction as
its own active worker; a business with none is skipped. No route, command
line verb or request reaches it.

Its env file, `@STAGING_SWEEP_ENV_FILE@`, holds these settings:

| Setting                        | What it is                                                                                     |
| ------------------------------ | ---------------------------------------------------------------------------------------------- |
| `AUTOMATION_FIRING`            | exactly `on` to sweep; unset or any other value is off                                         |
| `AUTOMATION_BUSINESS_KEYS`     | the business keys to sweep, comma separated, or `none`, written as `RECOVERY_BUSINESS_KEYS` is |
| `DATABASE_URL`                 | the application login, the one the endings loop holds on this machine                          |
| `DATABASE_LOOKUP_URL`          | the lookup login, which reads business ids and keys alone                                      |
| `DELEGATION_CREDENTIAL_KEY_ID` | the deployment's active delegation key id, also used for audit fingerprints                    |
| `DELEGATION_CREDENTIAL_KEYS`   | the deployment's keyring; missing or malformed means firing is refused before connecting       |

Unset means off: the run prints `automation sweep: firing off` and exits 0
before it reads another setting or opens a connection. On, it prints one
line of counts and no ids, `{"firing":"on","swept":n,"noWorker":m,"failed":f}`,
to `@STAGING_SWEEP_LOG@`. It exits 1 when a business failed, a key naming no
business included, and 2 on a settings problem, which it names on stderr. It
refuses to start beside any login or key held elsewhere, `DATABASE_ADMIN_URL`
among them.

The job ships unloaded, with its env file absent. Loading it with
`AUTOMATION_FIRING=on` is the owner's switch-on step, A5 of #1653, staging
first. Run one sweeping entry per environment: this job or the API process's
switch above, never both on. Both on is safe, since the claim starts each run
once, but doubles the work.
