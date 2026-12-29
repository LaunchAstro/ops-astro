<!-- SPDX-License-Identifier: AGPL-3.0-only -->

# Operator steps

Steps an operator runs by hand, each as a person of the business holding
`operations:manage` over all of it. Each section is a runbook entry for the
owner.

## Bind agencyastro.com's About page to Agency Astro

The step is `bind-own-site.mjs` (decisions in `bind-own-site.ts`). It binds
Agency Astro's own site to the business itself, with no client:

- repository `launchastro/agency-astro-astro`, branch `main`;
- Vercel project `prj_ZP8jeokQCN6SJsyuzkz4ISihdlHm`, host `agencyastro.com`;
- the page `https://agencyastro.com/about`, which maps to `src/pages/about.astro`.

It writes nothing else. A second run changes nothing and prints the same
revision. Run it on staging first, then on production, in daylight, after the
deploy that carries the own-site migration (`20261018020000_own_business_site`).

1. Sign in as yourself with the command line's `login` (docs/local/CLI.md),
   so your bearer is in your own token file. Never paste it into a chat or a
   ticket.
2. In a terminal on the M5, in a clean checkout of `main`, set:
   - `OPS_ASTRO_TOKEN`: that bearer, read from your token file, never an agent's;
   - `OPS_ASTRO_BUSINESS`: Agency Astro's business key;
   - `OPS_ASTRO_DEPLOYMENTS`: the deployment record folder;
   - `DATABASE_URL`: the application's login (`ops_astro_app`), never the owner's;
   - `DATABASE_ADMIN_URL` and `GOTRUE_URL`: as for the other operator steps.

   Leave `OPS_ASTRO_AGENT` and `OPS_ASTRO_DELEGATION` unset.

3. Run `node scripts/ops/bind-own-site.mjs`.
4. Check it printed `bound launchastro/agency-astro-astro`, the page line and
   `stored revision N`. A first run says `written`; any later run says
   `unchanged: nothing written`. A line starting `REFUSED` wrote nothing: read
   the reason, fix it, and run again.
5. Copy the `stored revision N` line onto the parent ticket (#1686) as the
   production record. The same revision is in the deployment record folder,
   under `act: own-site.bind`.
6. The capture pool is not in the database. The step prints its entry as
   `capture pool agencyPages entry "https://agencyastro.com/about"`. Give the
   site runner's `CapturePool.agencyPages` exactly that address: no trailing
   slash, since `/about/` answers 308 and the capture refuses redirects.

## Is Docker starting containers?

`node scripts/ops/docker-ready.mjs [folder...]` answers within a minute (#3752).
Run it before a test runner starts, with the runner's checkout and every folder
its containers mount, and again when a check that needs a container is red. It
starts one plain container, then one with those folders mounted read-only, each
under `OA_DOCKER_LIMIT` (25 s). Exit 0: Docker starts containers. Exit 75:
`DOCKER FROZEN, or far too slow`. It judges by time alone, so a very busy machine
can cause it too. Either way a check that needs a container proves nothing until
Docker answers. Look first for an unanswered macOS prompt on the Mac's screen. Exit 69: Docker refused, with its reason.

It also prints `GUARDED FOLDER` for each folder under Desktop, Documents or
Downloads, links into them included, and goes on.

`node scripts/ops/docker-ready.mjs --start run -d ...` is one container start
under that limit. Past it, it looks whether Docker still starts a plain container
and says so if not; two such looks in a row end the start, and so does
`OA_DOCKER_FETCH_LIMIT` (1800 s). A slow start or image download is waited for. `db:up`, `auth:up` and the nightly parts start
their containers this way.

## The nightly parts run on the M5

`nightly-parts.sh` first scans the whole history at its pinned main revision,
then runs the suites `tests/db/shard-plan.json` splits into parts
on `main`'s head at 02:00 (#2302). Each part runs on its own through
`scripts/db-conformance.mjs --shard i/k`, on its own throwaway Postgres, under
its own time limit (`NIGHTLY_PART_LIMIT`, 2700 s).

It runs only while the M5 is free (#3665). Before the night, each history scan
step and each part it waits until no heavy lock is held and the 1-minute load is under 12
(`NIGHTLY_ADMIT_LOAD`). The heavy locks are `~/.local/state/m5-heavy/lock`,
the M5's one shared lock, which the job holds while a step runs, and every
directory listed in `~/.local/state/m5-heavy/locks.conf` (one a line, `#`
comments). A round lists its own lock folder there. A lock exists while its
directory does; a `holder` file inside names who holds it. If the job is still
waiting at 06:00 local (`NIGHTLY_DEADLINE`), it logs `NIGHTLY-PARTS DEFERRED`
with the reason and exits 0. A history scan step starts only before that time,
on a free M5 too; for a run by hand later in the day, set `NIGHTLY_DEADLINE`.
While it waits it lets go of the shared lock, and no scan step or part runs
until it holds that lock again. It starts once a night: a second start the same
night does nothing. It also takes a gate slot in `~/.oa-gate-slots`.

No step can hold the night, or the lock, for good (#3750). The history scan has
two steps, `content` and `secrets`, each under `NIGHTLY_SCAN_LIMIT` (5400 s).
One past its limit is ended and reported as failed with the reason, never as a
pass. Clean-up lets go of the lock and the slot first; each later clean-up step
has `NIGHTLY_CLEANUP_LIMIT` (300 s) and logs `NIGHTLY-CLEANUP FAIL` when it
fails. Each `gh` call has 120 s, Postgres 5 s a look
and 120 s to answer, and every other outside command `NIGHTLY_STEP_LIMIT`
(900 s). The lock and the slot are removed only while they name this run. Only
processes the script started, by their recorded number, are ever ended.

It works from a clone of its own,
`~/.local/state/ops-astro-nightly-parts/clone` (`NIGHTLY_CLONE`): `main` alone,
its whole history, no checked-out files, about 90 MB. A missing clone is made
at the start of the night. A clone under Desktop, Documents or Downloads is
refused: macOS can stop a program there behind a privacy prompt until someone
clicks. The night's worktree is in `~/trials` and is removed at the end.
`NIGHTLY_ROOT` is one setting for both: with it, the clone is `clone` and the
worktrees are in `checkouts` under that folder, refused in the same three places.

Before the history scan the night looks whether Docker starts containers, with
its worktree as the mounted folder (#3752). If not, it reports that at once as
the suite `setup`, still runs the scan, looks again, and then runs the parts or
exits 2. After a part cut off at its time limit with no failed assertion named, it
looks once more: if Docker has stopped starting containers, the part is logged
`NIGHTLY-PART NOT COUNTED` and not reported red. A part that failed by itself is
always red.

A red suite opens one `nightly parts: <suite> red on main` issue, or comments
on the open one with that exact title, as the plist's `NIGHTLY_GH_USER`. The
body names the red parts and their failing assertions. The `nightly-parts`
label is added afterwards when the login may add it. A report that does not
land logs `NIGHTLY-REPORT FAIL` and the night exits 3. Logs:
`~/Library/Logs/ops-astro-nightly-parts/<date>.log`. Detailed history findings
stay in `<date>-history.log` beside it, and never enter an issue body. Configure
`HUB_GATE_TERMS` with the external private-list path and, where required,
`HUB_GATE_LITERAL_HISTORY_RECEIPT` with the external approval receipt path in
the LaunchAgent environment. A missing list is a failed history scan.
If no approval receipt is needed, replace
`@NIGHTLY_GATE_LITERAL_HISTORY_RECEIPT@` with an empty string, or omit both
the `HUB_GATE_LITERAL_HISTORY_RECEIPT` key and its string from the plist.
Do not leave the placeholder text as the variable's value.
To install on the M5, copy
the script outside any checkout (to
`~/Library/Application Support/ops-astro-nightly-parts/`), fill the plist's
`@...@` fields into `~/Library/LaunchAgents/`, then
`launchctl bootstrap gui/501 <plist>`: through `gui/501`, never bare ssh, since
only there does `gh` reach the keychain.

For a manual history check, the installed copy supports
`bash "/path/to/installed/nightly-parts.sh" --history "/path/to/repo" FULL_COMMIT_SHA`.
It uses `scripts/gate/full-history.sh` and the scanners in the supplied
checkout, so use a trusted, complete checkout at the revision being checked.
The repository path may be absolute or relative to your current directory.
Set the same private-list and optional receipt variables in your terminal.
Keep its output private, since it contains detailed scan findings. This
manual mode runs only the history check and does not change the schedule.

## Fill a business with demo data, and take it out again

The step is `demo-data.mjs` (plan in `demo-data-plan.ts`, safeguards in
`demo-data-checks.ts`, removal in `demo-data-remove.ts`). It needs the grants
its commands are declared with, and checks them before it writes. It makes
three made-up clients, a `Demo` tag, fourteen tasks across every state
(new, planned, waiting on review, accepted, in progress, waiting on client,
on hold and done) with comments, three plans played back for review, and
three side-chat threads. Every name starts `Demo `, every address is
example.com or .test, and nothing is assigned, launched, invited, mentioned
or sent to a model.

1. Sign in as yourself with the command line's `login`, as above.
2. Set `OPS_ASTRO_TOKEN` (that bearer), `OPS_ASTRO_API` (the app's address)
   and `OPS_ASTRO_BUSINESS`. Leave `OPS_ASTRO_AGENT` and
   `OPS_ASTRO_DELEGATION` unset.
3. Run `node scripts/ops/demo-data.mjs seed <manifest.json>`. The manifest
   lists every id the run made, and holds no credential. Running it again
   with the same manifest carries on and makes nothing twice.
4. To take it out, run `node scripts/ops/demo-data.mjs remove <manifest.json>`.
   It reads every task the manifest lists, stops before any change if one is no
   longer the demo task it made, cannot be read, or has any subtask (the demo
   makes none, and trashing a task trashes what sits under it), then trashes
   them. Each trash names its one task, so a subtask filed after the read is
   refused (`TRASH_SUBTREE_CHANGED`) and nothing is trashed with it. After a
   refusal, deal with what it found and run it again: each run is new to the
   server, so an old refusal is not replayed.
   The clients, the tag and the threads stay, named Demo: no command removes
   them yet (#2209).
