# Map of this repository

Read this first. It tells an agent with only this checkout what each part of
the repository is, how the parts connect, which parts work, and where new
code goes. Nothing here needs round files, private notes or the Work Map's
settings.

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
- This file is the one source for which section owns a path. The Work Map
  is switching to read it (LaunchAstro/code-factory#39); until then its
  private settings hold a copy of these paths. Ticket placements, ticket
  types and bug ratings stay in the Work Map's settings.

The tool is `scripts/repo-map.mjs` with `scripts/repo-map/`, a copy of Code Factory's
`orchestration/repo-map.mjs` and its `repo-map/` folder at commit `e7e52681` (LaunchAstro/code-factory).
Change it there first, then copy it here byte for byte. Its cases are
`tests/ci/repo-map-*cases.mjs` (`pnpm map:cases`).

## How the parts connect

[ARCHITECTURE.md](ARCHITECTURE.md) describes the core packages and the one-way
layering that `pnpm deps:cruise` enforces. A generated connections file
between sections and packages is not here yet (LaunchAstro/ops-astro#3670).

## Which parts work

Not here yet: each section's state and its open major bugs, written from the
Work Map Sync (LaunchAstro/ops-astro#3671). Until then,
[ARCHITECTURE.md](ARCHITECTURE.md) and [the local slice](docs/local/README.md)
say what is built and what proves it.

## How to build here

[AGENTS.md](AGENTS.md) holds the build loop and the review rule, and
[CONTRIBUTING.md](CONTRIBUTING.md) the merge rule. The full build guide joins
this file with LaunchAstro/ops-astro#3671.
