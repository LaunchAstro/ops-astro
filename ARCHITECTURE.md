# Architecture

The application is planned as a container package with an organisation-owned
database. Part of it now exists as a local task slice.
[The local slice](docs/local/README.md) describes what that slice does, what
proves it, and where it falls short. The
[current decisions](docs/current-decisions.md) separate selected direction
from proposals and pending proof.

Read the state column below as implemented and tested on one machine. No
review of the integrated head has been recorded, so nothing here is accepted.

## Product structure

| Responsibility              | Home                       | State                                                                                                                                                                                                                                                                                  |
| --------------------------- | -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Commands and reads          | `packages/core-commands`   | The person and agent envelopes, every command handler and the read dispatch, with tests.                                                                                                                                                                                               |
| Wire contract               | `packages/core-wire`       | The command surface: every command and read, its path and prefix, with tests.                                                                                                                                                                                                          |
| Payload digest              | `packages/core-digest`     | The canonical payload and its hash, shared by the server and the command line, with tests.                                                                                                                                                                                             |
| Reference contract          | `packages/core-reference`  | The reference export file and import request, their shapes and schemas, shared by the server and the command line.                                                                                                                                                                     |
| Runtime and agent execution | `packages/core-runtime`    | Propose, decide, pick up, hand back and the recovery classifier, with tests. Nothing dispatches and nothing acts.                                                                                                                                                                      |
| Agent loop                  | `packages/core-agent`      | The agent on the pinned LangChain stack (#1623): `createAgent` over LangGraph, `MemorySaver` only, its one model the broker's turn with no retry, call limits that raise, and no tracing, inherited or explicit. The only package that imports the stack. With tests.                  |
| Records engine              | `packages/core-records`    | Tenancy, identity, authority, fixed-slot records, the task type and the refusal register, with tests.                                                                                                                                                                                  |
| Credential broker           | `packages/core-custody`    | Custody's own process holds provider credentials and is a model call's one egress (AW-01), with tests.                                                                                                                                                                                 |
| Provider operations         | `packages/core-connectors` | The operation catalogue and the live correction's catalogued operations and envelope (C80); model operations and their twelve declarations, data classes, the replay provider (AW-01), with tests.                                                                                     |
| Sandbox grammars            | `packages/core-sandbox`    | The sandbox contract's closed grammars (ADR 0048): strict JSON, proxy requests and create bodies, daemon replies, attach frames, a run's output (O1-O4), its input (I1-I6: request, tree, pin, lockfile, record), the pin list and B3's env, with tests. Nothing runs a container yet. |
| Shared interface components | `packages/ui`              | Primitives, state, styles and the slice's surfaces, with tests.                                                                                                                                                                                                                        |
| HTTP boundary               | `apps/api`                 | Hono, one route per declared command, with tests.                                                                                                                                                                                                                                      |
| Command line                | `apps/cli`                 | A client of that same API, holding no privileged path.                                                                                                                                                                                                                                 |
| Web application             | `apps/web`                 | React and Vite: sign-in, task list, task detail, comments and settings, with tests.                                                                                                                                                                                                    |
| Worker                      | `apps/worker`              | Not built                                                                                                                                                                                                                                                                              |
| Declarative presets         | `presets`                  | Not built                                                                                                                                                                                                                                                                              |

The core packages are layered, and the arrows point one way: records at the
bottom, the runtime on it, the command package on both, and the apps on top.
The wire contract (`core-wire`, the command surface) and the payload digest
(`core-digest`) are leaves beside them, which the web and the command line
load without the database. Every package is entered only through its
`src/index.ts`, with no exception. `pnpm deps:cruise` fails on an import that
points up a layer or past an index (`.dependency-cruiser.cjs`).

```text
apps/api ─► core-commands ─► core-runtime ─► core-records (and core-wire, core-digest)
apps/web ─► core-wire ─(types)─► core-records
apps/cli ─► core-wire, core-digest, core-reference
core-commands ─► core-wire, core-digest, core-reference
core-connectors ─► core-digest
core-agent ─► core-wire
core-sandbox (a leaf: imports no other package)
```

The rows marked not built are empty directories holding only a
`.gitkeep`. The rest are source with tests beside them, run against a real
local Postgres on one machine. [The local slice](docs/local/README.md) holds
the commands, the evidence and the limits. A green tooling run proves this
checkout builds, types, lints and passes its own tests. It proves nothing about
a deployment, and there is no deployment.

No worker effect exists, and the runtime makes no provider call. Custody's
process can send one to a listed destination (AW-01); nothing in the runtime
asks it to yet. A constraint keeps `planned_steps.dispatched_at` null, and an
attempt names no provider and no model. An earlier proposal described a
deterministic worker that performs one local effect. That part was not built.
[The runtime](docs/local/RUNTIME.md) says where the seam is.

## Runtime and data

TypeScript, React, Vite, and Hono are the selected application baseline.
Supabase/Postgres owns operational records. Supabase Auth is the first login
provider behind the product's permissions contract. A person remains in the
business record when their login is removed.

Tasks use the fixed-slot records engine. Human tasks remain separate from
machine runs and steps. Permissions are resource- and action-specific;
assignment and clearance alone never grant access. Each business has a
structural isolation boundary across database relationships and derived keys.
All four hold in the tree. [The data layer](docs/local/DATA.md) has the slots,
the migrations and the tenancy suites, and
[authority](docs/local/AUTHORITY.md) has the credential, membership and grant
model the API resolves against.

A command's facts are one `COMMAND_SURFACE` row
(`packages/core-wire/src/surface.ts`): its authority target,
expected-revision rule, `untargetedIdentifiers`, `runtimeShaped` and `agent`
reach. `prepare.ts` reads the row. The handlers are a typed table keyed by the
same name (`HANDLERS` in `commands/handlers.ts`), kept off the row because the
web client imports the surface. A read's facts are one `READ_CATALOGUE` row
(`reads/catalogue.ts`): identifiers, operand check (`parse`), spine, subject,
authority mode, outsider-not-found and serve. A row is either a `SpineRow` or a
`BusinessRow`. A `SpineRow` is handed the task spine and its subject, both read
before the grant check. A `BusinessRow` is handed neither. `reads/dispatch.ts`
runs one pipeline over the row. See the
[stack](docs/adr/0019-app-layer-vite-react-hono.md),
[records](docs/adr/0030-fixed-typed-slots-no-runtime-ddl.md), and
[identity and permissions](docs/adr/0014-business-id-on-every-table-and-key.md)
decisions.

## Execution and review

A gate definition creates an instance against a versioned proposal. An
append-only decision records the authorised response. Execution checks current
permission, approval freshness, and the available budget before an effect.
Revisions retain valid completed work and prior costs. Rejection stops work
until an authorised restart.

A small execution module owns claim, apply, and settlement. Recovery must not
introduce a second effect. An uncertain external result stays uncertain until
reconciled. The execution graph projects stored facts and grants no authority.
See the [task and gate contract](docs/adr/0013-gate-triple.md).

`packages/core-runtime` implements that shape as five transactions and a
recovery classifier, described in [the runtime](docs/local/RUNTIME.md). The
effect at the end of it does not exist. Work is claimed under a fenced lease
and handed back, and nothing is dispatched to a provider.

The credential broker, egress controls, sandbox, and database roles provide
containment. A human decision alone provides no process isolation. The
[sandbox approval hold](docs/adr/0048-sandbox-launcher-contract-drafted-reviewed-not-built.md)
applies before its implementation.

## Knowledge, diagnostics, and analytics

Postgres is the canonical knowledge store. The document-body format remains
open for rich-document fidelity review. A Markdown export is a projection,
with no implicit writeback.

Langfuse is selected for optional diagnostic tracing. It does not own task
state, decisions, or budget enforcement. Its ClickHouse schema and credentials
remain separate from business analytics. The initial data design must name
both roles, their access rules, retention, and recovery. No deployment or
integration is proven here. See the
[knowledge](docs/adr/0031-postgres-canonical-knowledge.md) and
[tracing decisions](docs/adr/0069-tracing-and-analytics.md).

## Shared contracts and acceptance

[Design-system ownership](docs/design-system.md) and the
[capability-map contract](docs/capability-map.md) are foundation contracts.
Transfer only the shared components needed by the first product slice, then
prove their behaviour and visual fidelity. The components the slice needs have
been transferred into `packages/ui` with tests. The typed registry and the
independent code-discovery checks have not been built, so nothing enforces the
contract yet.
[The web application](docs/local/WEB.md) records the visual gaps that remain
against the pinned mockup.

Use these evidence states consistently: **not built**; **written, not
applied**; **built, not enabled**; **live, verified against a named revision
and environment**. A test of a fixture does not change a production component's
state. Missing operational facts must remain visibly missing.
