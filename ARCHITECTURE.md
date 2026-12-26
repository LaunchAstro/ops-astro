# Architecture

The application is planned as a container package with an organisation-owned
database. It runs on one machine as [the local slice](docs/local/README.md),
and in production (see [What is deployed](#what-is-deployed)).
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
| Runtime and agent execution | `packages/core-runtime`    | Propose, decide, pick up, dispatch, observe, hand back and the recovery classifier, with tests.                                                                                                                                                                                        |
| Agent loop                  | `packages/core-agent`      | The agent on the pinned LangChain stack (#1623): `createAgent` over LangGraph, `MemorySaver` only, its one model the broker's turn with no retry, call limits that raise, and no tracing, inherited or explicit. The only package that imports the stack. With tests.                  |
| Records engine              | `packages/core-records`    | Tenancy, identity, authority, fixed-slot records, the task type and the refusal register, with tests.                                                                                                                                                                                  |
| Credential broker           | `packages/core-custody`    | Custody's own process holds provider credentials and is a model call's one egress (AW-01), with tests.                                                                                                                                                                                 |
| Provider operations         | `packages/core-connectors` | The operation catalogue and the live correction's catalogued operations and envelope (C80); model operations and their twelve declarations, data classes, the replay provider (AW-01), with tests.                                                                                     |
| Sandbox grammars            | `packages/core-sandbox`    | The sandbox contract's closed grammars (ADR 0048): strict JSON, proxy requests and create bodies, daemon replies, attach frames, a run's output (O1-O4), its input (I1-I6: request, tree, pin, lockfile, record), the pin list and B3's env, with tests. Nothing runs a container yet. |
| Shared interface components | `packages/ui`              | Primitives, state, styles and the slice's surfaces, with tests.                                                                                                                                                                                                                        |
| HTTP boundary               | `apps/api`                 | Hono, one route per declared command, with tests.                                                                                                                                                                                                                                      |
| Command line                | `apps/cli`                 | A client of that same API, holding no privileged path.                                                                                                                                                                                                                                 |
| Web application             | `apps/web`                 | React and Vite: sign-in, task list, task detail, comments and settings, with tests.                                                                                                                                                                                                    |
| Worker                      | `apps/worker`              | Proposes one change under its delegation and, once a person approves it, applies it once through the API (`worker.ts`), with tests.                                                                                                                                                    |
| Agent test commands         | `apps/agent-tests`         | Runs a named case set against the replay fake or, started by the owner, the ChatGPT plan.                                                                                                                                                                                              |
| Login jobs                  | `apps/auth-admin`          | The function that does the sign-in provider's admin work for logins and passwords.                                                                                                                                                                                                     |
| Scheduled automations       | `apps/automations`         | One occurrence sweep per run. Off unless `AUTOMATION_FIRING` is `on`.                                                                                                                                                                                                                  |
| Endings loop                | `apps/endings`             | The loop that carries out owed account endings.                                                                                                                                                                                                                                        |
| Alert forwarder             | `apps/forwarder`           | Reads the API's event table on the M5 and sends errors and alerts on.                                                                                                                                                                                                                  |
| File scanner                | `apps/file-scanner`        | Checks uploaded references for viruses on the M5. Off unless `FILE_SCANNER` is on.                                                                                                                                                                                                     |
| Local runner                | `apps/local-agent`         | The loopback runner behind the broker's `local_gpt` destination.                                                                                                                                                                                                                       |
| Media gate                  | `apps/media-gate`          | The function that holds the file store's key and makes its calls. Nothing calls it yet.                                                                                                                                                                                                |
| Mail                        | `apps/mail`                | Sends inbox mail and owed invitations. Off unless `MAIL_DELIVERY` is on.                                                                                                                                                                                                               |
| Model agent                 | `apps/model-agent`         | Holds the model providers on the owner's machine and carries calls over Realtime.                                                                                                                                                                                                      |
| Site runner                 | `apps/site-runner`         | Locates and applies website corrections from the M5.                                                                                                                                                                                                                                   |
| Trace export                | `apps/trace-export`        | Sends traces to Langfuse on the M5. Off unless `TRACE_EXPORT` is on.                                                                                                                                                                                                                   |
| Declarative presets         | `presets`                  | Not built                                                                                                                                                                                                                                                                              |

The core packages are layered, and the arrows point one way: records at the
bottom, the runtime on it, the command package on both, and the apps on top.
The wire contract (`core-wire`, the command surface) and the payload digest
(`core-digest`) are leaves beside them, which the web and the command line
load without the database. Every package is entered through its `src/index.ts`,
but for the few entries `.dependency-cruiser.cjs` names with their reasons.
`pnpm deps:cruise` fails on an import that points up a layer or past an index.

```text
apps/api ─► core-commands ─► core-runtime ─► core-records (and core-wire, core-digest)
apps/web ─► core-wire ─(types)─► core-records
apps/cli ─► core-wire, core-digest
core-commands ─► core-wire, core-digest
core-connectors ─► core-digest
core-agent ─► core-wire
core-sandbox (a leaf: imports no other package)
```

`presets` is an empty directory holding only a `.gitkeep`. The rest are source,
tested against a real local Postgres on one machine.
[The local slice](docs/local/README.md) holds the commands, the evidence and
the limits. A green tooling run proves this checkout builds, types, lints and
passes its own tests. It proves nothing about a deployment.

The runtime itself reaches no provider. It marks a step dispatched under the
lease (`packages/core-runtime/src/dispatch.ts`, migration 0033), the worker
applies the approved effect through the API, and `observe.ts` settles the hold.
A model call leaves only through custody (AW-01).
[The runtime](docs/local/RUNTIME.md) has the detail.

## What is deployed

- **Production** is the maintainer's own installation: one Supabase project for
  the database and sign-in, and one Vercel project for the web app and API.
  [Its page](deploy/production/README.md) has every step.
- **Staging** runs the same tooling on made-up data
  ([its page](deploy/staging/README.md)).
- **The M5**, the owner's machine, runs the agent work from `deploy/m5/` and
  the worker and alert forwarder from `deploy/production/`.

A file in `deploy/` shows how a part is run. It does not show that the part is
running or switched on now, or which commit is live. This repository does not
record either: ask the owner, or read the deployment. Releases go out as the
owner's batches (OD-07 in [current decisions](docs/current-decisions.md)), so
main is usually ahead of production.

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
recovery classifier, described in [the runtime](docs/local/RUNTIME.md). Work is
claimed under a fenced lease, dispatched, observed and handed back. The effect
is applied by the lease holder, never by the runtime.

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
