# Map of this repository

Read this first. It tells an agent with only this checkout what each part of
the repository is, how the parts connect, which parts work, and where new
code goes. Nothing here needs round files, private notes or the Work Map's
settings.

| Question                      | Read                                                                                                                                                                     |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| What is there?                | [The section map](docs/map/sections.json), then the parts table in [ARCHITECTURE.md](ARCHITECTURE.md)                                                                    |
| What works, and is it live?   | The state column in [ARCHITECTURE.md](ARCHITECTURE.md), then [What is deployed](ARCHITECTURE.md#what-is-deployed)                                                        |
| What connects to what?        | [The connections](docs/map/connections.md)                                                                                                                               |
| What is left, and its bugs?   | [The status page](docs/map/status.md), as of the Sync it names. Today's list is on GitHub: `gh issue list --label "area: <id>" --limit 200`                              |
| What is blocked, and by what? | GitHub's blocked-by links: `gh api repos/LaunchAstro/ops-astro/issues/<n>/dependencies/blocked_by`. The [tracker page](docs/agents/issue-tracker.md) explains the labels |

## What each part is: the section map

[docs/map/sections.json](docs/map/sections.json) puts every tracked path in
one of 28 sections, each with a title and a sentence on what it does. Paths
under `shared` (manifests, lockfiles, root documents, `docs/`) belong to no
single section.

- The matching glob with the most literal characters owns a path. On a tie
  the earlier rule wins: `shared` first, then the sections in file order.
- Ask the map before you create a file: `pnpm map:which <path>...` prints
  each path's section, `shared` or `unowned`.
- `pnpm map:check` fails when a file added since `origin/main` belongs to no
  section. Fix it in the same pull request: add a glob for the new path to
  the section that owns it, or to `shared`. Files already unowned are
  counted on every run and listed for their own ticket, never failed.
- This file is the one source for which section owns a path. A ticket's
  section, type and bug grade are its labels on GitHub
  ([tracker page](docs/agents/issue-tracker.md)).
- A section with no paths has no code of its own yet. Look for planned pages in
  the route manifest, `apps/web/src/manifest.ts`, which names the ticket that
  builds each one. The client portal's own files are few: the questionnaire
  pages it opens for a client live in `crm`.

The tool is `scripts/repo-map.mjs` with `scripts/repo-map/`, a copy of Code Factory's
`orchestration/repo-map.mjs` and its `repo-map/` folder at commit `9e315522` (LaunchAstro/code-factory).
Change it there first, then copy it here byte for byte. Its cases are
`tests/ci/repo-map-*cases.mjs` (`pnpm map:cases`).

## How the parts connect

[docs/map/connections.md](docs/map/connections.md) lists, for each workspace
package folder, the packages it depends on, and for each section, the
sections its source imports from. It is generated from the code (test files
left out), so it cannot drift:

- `pnpm map:connections` rewrites it; commit the result with the change that
  moved an import or a dependency.
- `pnpm map:connections:check` fails a pull request whose file is out of
  date, printing each added (`+`) and removed (`-`) line.

[ARCHITECTURE.md](ARCHITECTURE.md) explains the core packages and the one-way
layering between them, which `pnpm deps:cruise` enforces: an import that
points up a layer or past a package's `src/index.ts` fails.

## Which parts work

[docs/map/status.md](docs/map/status.md) gives each section's state (built,
partial or not started), its done and total tickets, its open major and
minor bugs by ticket number, and how many open bugs have no rating yet, from
the Work Map Sync named at its top. "Not started" means no ticket placed in the
section is done; the section can still hold code. It is ticket progress, not proof that a
part is deployed or switched on: for that, read
[ARCHITECTURE.md](ARCHITECTURE.md) and [the local slice](docs/local/README.md),
which say what is built and what proves it. Security tickets are never listed
or counted in that table.

Below the table, "Blocked tickets" lists, for each section, every open ticket
that waits on another open ticket and what it waits on, from GitHub's own
blocked-by links. Read it before you pick up a ticket. It names only tickets
in the public repositories that `repositories` in
[docs/map/sections.json](docs/map/sections.json) lists; any other is counted.
A blocked security ticket is listed by number alone.

The file is never edited by hand. After a complete Work Map Sync, whoever
runs the Work Map writes it with
`pnpm map:status --snapshot <data>/snapshot.json --cache <data>/work-cache.json`
and lands it in an ordinary pull request. An incomplete Sync is refused.

## How to build here

**The loop.** [AGENTS.md](AGENTS.md) routes all work: spec, tickets, then one
ticket per branch and worktree, test first. [CONTRIBUTING.md](CONTRIBUTING.md)
holds the review and merge rules. Write Australian English, sentence-case
headings, no em dashes.

**Where new code goes.**

- Run `pnpm map:which <path>` for the path you plan to create. If it says
  `unowned`, pick a path a section already covers, or add a glob for it to
  the right section in [docs/map/sections.json](docs/map/sections.json) in
  the same pull request.
- Packages are layered (records at the bottom, then the runtime, then
  commands, apps on top) and each is entered only through its
  `src/index.ts`. [ARCHITECTURE.md](ARCHITECTURE.md) has the rule.
- A new command is a row in `COMMAND_SURFACE`
  (`packages/core-wire/src/surface.ts`) and a handler in `HANDLERS`
  (`packages/core-commands/src/commands/handlers.ts`). A new read is a row in
  `READ_CATALOGUE` (`packages/core-commands/src/reads/catalogue.ts`).
- Screens live in `apps/web/src/screens`, shared components in
  `packages/ui`, migrations in `migrations/` (a new ID sorts after the
  newest, and an applied migration never changes), tests under
  `tests/<area>/`.

**Test commands.**

| What                             | Command                                            |
| -------------------------------- | -------------------------------------------------- |
| One test file                    | `pnpm exec vitest run <file> --maxWorkers=1`       |
| One `node:test` case file        | `node --test <file>`                               |
| Types, lint, format              | `pnpm typecheck`, `pnpm lint`, `pnpm format:check` |
| The section map and connections  | `pnpm map:check`, `pnpm map:connections:check`     |
| Every blocking gate, in order    | `pnpm check`                                       |
| Database suites (local Postgres) | see [the local slice](docs/local/README.md)        |

**One heavy job at a time.** The build machine is shared. Run one heavy job
at a time on it: one whole suite, one database run or one batch, never two
side by side. Start a runner at five workers or fewer and let it admit a new
unit only while the one-minute load is under 12; above 16 it admits nothing.
Single files and fast gates run only between heavy jobs, one at a time,
under load 8. A red seen while the load was over 16 gets one solo rerun
before it counts.
