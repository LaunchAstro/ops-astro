<!-- SPDX-License-Identifier: AGPL-3.0-only -->

# The bounded runtime, as lane L4 built it

Propose, decide, pick up, hand back, and the one classifier that closes work
nobody can claim any more. The authority half is [AUTHORITY.md](AUTHORITY.md)
and the data half is [DATA.md](DATA.md); this file is what happens between a
person deciding and a hold being released.

Nothing here is a plan. Every mechanism below is implemented in the tree and
tested by the cases named beside it, and [what is not here](#what-is-not-here)
says what is not. Implemented and tested is not reviewed or accepted. An
independent review of the runtime left findings that are still open, and the
review record lives with the build run's evidence rather than in this
repository. Until those findings are closed and the integrated head is reviewed
and accepted, read "proved" below as "a test asserts it", not as "done". The
joint gates were green at 9ddfa09, at ca0b79c, at 67fa922, at e84add2, at
9abf30d, at 1486b4c, and, as the binding gates, at f10e96f, the code head
these docs describe (`pnpm test` 6343 passed and 24 skipped, `tests/acceptance`
3862 and 16, `db:conformance` 195 named suites, 5546 of 5546, `db:cases` 15 of
15 and `pnpm check` green). The docs commit on top of it changes only `docs/**`
and `tests/docs/**`.
[PROOFS.md](PROOFS.md) holds the full count table.

## The shape of it

Five transactions, in the order the accepted transaction contract names them.

| Boundary | Module        | What commits together                                                                |
| -------- | ------------- | ------------------------------------------------------------------------------------ |
| T1       | `propose.ts`  | version, planned run, step, rendered evidence pack, pending gate                     |
| T2       | `decide.ts`   | signed decision and chain link, envelope, reservation, immutable attempt, held total |
| T3       | `pickup.ts`   | delegation, fenced lease, reservation bound once, attempt dispatched                 |
| T4       | `handback.ts` | lease released, delegation settled, attempt outcome, reservation's disposition       |
| T5       | `recovery.ts` | the bounded classifier: `held` → `abandoned`, or `actual` at its calls' spend, once  |

Dispatch and observation came later, in transactions of their own. `dispatch.ts`
(T2c1, migration 0033) rechecks the effect-time facts under its locks, sets the
attempt's `dispatch_marker` and `planned_steps.dispatched_at`, and commits before
any effect. The lease holder then applies the effect through the API, and
`observe.ts` (T2c2, T2d) records it and settles the hold.

The state name `dispatched` does not mean that mark. Pickup sets
`state = 'dispatched'` and the attempt's `lease_id` together (`pickup.ts`,
`pickup`), so an attempt in that state holds a live lease and may not be marked
yet. `dispatch_marker` says whether it is. `pickup` returns its
`declaredIncompleteness` in the payload, so no caller has to discover it.
Migration 0014
declares `dispatched` as an attempt state and keeps `dispatch_marker` as a
separate column (`migrations/0014_runtime_attempts.sql`,
`attempts_state_known`). The name stays. Renaming the state needs a migration
and changes no behaviour.

A gate is bound to its version, not only to its business, since migration
0021 (`migrations/0021_runtime_gate_version_binding.sql:36-53`). Three
composite foreign keys hold it: the gate's run plans the gate's version
(`gates_run_in_same_version`), its step is a step of that run
(`gates_step_in_same_run`), and its version is a version of its lineage
(`gates_version_in_same_lineage`). A gate pointed at another version's run or
step cannot be written, so it cannot be decided (ledger G01).

Since migration 0030 its evidence pack is bound as well
(`migrations/0030_gate_pack_bound_to_version.sql`;
`tests/runtime/gate-pack-binding.test.ts`).
`gates_pack_in_same_version` requires the gate's pack to be a pack of its
version, a foreign key on `(business_id, evidence_pack_id, version_id)`. The
trigger `gates_version_fixed_once_decided` runs before an update of
`gates.version_id` that changes the value. It refuses the change when the stored
state is anything but `pending`, or when a row in `gate_decisions` names the
gate, whatever the gate's state; the second rule covers a decided gate whose
state was reset to `pending`. So a decided or superseded gate keeps its version.
An expired gate is stored as `pending`: no runtime path writes the state
`expired`, which the read derives from `expires_at`
(`packages/core-commands/src/reads/proposals.ts:103-104`). So an undecided gate
past its expiry is not covered, the residual left to Nathan. Migration 0030
takes SHARE ROW EXCLUSIVE on `gates` before it checks the rows already written
and holds it until it commits, so no gate can change between that check and the
trigger's creation (`tests/runtime/decided-gate-upgrade-race.test.ts`).
Before that it takes SHARE on `proposal_versions`. A proposal writes
`evidence_packs` and `gates` in either order (a first version writes its pack
and then its gate; a successor supersedes the old gate first), but always
writes `proposal_versions` first (`proposal-writer.ts`). So an upgrade
overlapping a proposal waits for it, or makes it wait, instead of deadlocking
(SOL-R3R2-1, the same test).

## The one rule the whole thing rests on

**Discover, lock, re-read, then write.** The lock order is the contract's: cap,
envelope, task, run, step, lineage, gate, lease, delegation, reservation,
operation. One class goes in front of it. The order lives once, in `locks.ts`,
and the four handlers do not repeat it. `acquire` takes the whole set, sorts it by
class and by key inside a class, and issues the statements in that order, so a
handler that lists a lease before a cap still takes the cap first.

The class in front is `chain`, the business's decision chain (R10, `LOCK_ORDER`,
`locks.ts:26-45`). It has no row, so it is a transaction-scoped advisory lock
(`:105-110`). `task.decide` takes it before the cap (the `chain` request in
`decide`, `decide.ts`), so a second approval racing in the same business waits
on the chain lock, not on the cap row.

`task.reparent` and `task.move` take a per-business advisory lock,
`task.placement`, in the envelope before the target row lock (their `serialise`
in `COMMAND_SURFACE`, `core-wire/src/surface.ts`; `serialiseOn` in
`prepareCommand`, `commands/prepare.ts`). One key serves both, because a move
carries its subtree's board and a reparent reads its parent, so either could
otherwise hold a row the other waits for.

`task.propose` takes cap, envelope, task, lineage, then the superseded version's
holds, live lease and delegation, in one ordered call (`lockProposal`,
`propose.ts`). It is declared `targetLock: 'runtime'`
(`COMMAND_SURFACE`, `core-wire/src/surface.ts`), so the command envelope only reads
the task and does not lock it (`prepareCommand`, `commands/prepare.ts`).
`proposeOnTask` compares the expected revision once the runtime's locks are held
(`commands/tasks-propose.ts`).

Under those locks, `task.propose` checks the cap's currency and room and the
open envelope's, T1's "existing budget authority", as the handback's successor
bound does (`refuseBeyondBudget`, `propose.ts`). The envelope is asked first
(`refuseBeyondEnvelope`), and each room is less what superseding the live
versions gives back, by the rule the classifier closes a hold by
(`releasedOnClosing`, `budget-ledger.ts`, #836): a hold closes at its settled
model calls' spend, and a marked hold or one with a call still open gives back
nothing. The cap is the open envelope's, else the one the caller passed, else
the business cap: with no `capId` passed, which is `task.restart`,
`lockProposal` reads the business cap (`readBusinessCapId`) and locks it with
the rest of the set. The check runs
after a named lineage is found, on this task and live, and before the first
write, a new lineage's row included, so a lineage on another task is
`LINEAGE_NOT_ON_TASK` whatever its ceiling. A version in another currency, or a
ceiling past either room, is `PROPOSAL_SCOPE_EXCEEDED` 422 with nothing written.
Caller lineage ids are lower-cased in `lockProposal`
(`tests/runtime/propose-operands-and-authority.test.ts`,
`tests/runtime/propose-open-envelope-and-lineage.test.ts`). With no envelope and no cap there is
no ceiling to check, and the decision answers `BUDGET_UNAVAILABLE`.

Grants stay outside that order. `task.pickup` share-locks the grant chain behind
the claim's authority before it acquires the runtime set: the claimant's own
grants in the collection and every grant they descend from
(`holdCoveringGrants`, `recovery.ts`, called from `pickup`). That mirrors
`grant.revoke`, which takes `for update` on the revoked grant before any runtime
lock (`revokeGrantAsManager`, `commands/authority-controls.ts`). The two
serialise on the grant row. A revocation that locks first is seen by the
pickup's authority read. One that locks second waits for the pickup to commit
and then finds its lease in its first discovery. So a pickup cannot grow a
revocation's affected set between discovery and locks. Neither side waits on a
grant while it holds runtime locks. `tests/runtime/retry-bounds.test.ts` traces
the order on a real run: the revocation's first locking statement is its grant
row, and it waits on the parked pickup's transaction for that row.

`task.decide` holds the decider's covering grants for share before its runtime
locks, as pickup does, and checks the current decide grant again under the
locks, after `lockedInstant` and before the first write (`decide`,
`decide.ts`). A revocation that locks the grant first is seen by that check,
and the decision is refused `SCOPE_NOT_GRANTED` with nothing written. One that
arrives second waits for the decision to commit
(`tests/runtime/decide-cancel-revoke-races.test.ts`). The check judges the decide
grant again at the locked instant (`checkAuthorityAt`, `lockedAt`), so a grant
that expires while the decision waits on the chain or the cap does not count
(`checkAuthorityAt`, `recovery.ts`; `tests/runtime/decide-cancel-lifecycle-under-lock.test.ts`).

The runtime's other person checks under the locks are judged the same way. In
pickup, heartbeat and handback, a person's write on the task, and for an agent
pickup the delegating person's read, comment and write, are judged at the locked
instant (`checkAuthorityAt`, `lockedAt`). An agent's delegation reaches the
task's collection, and `run` too where the delegating person holds `run:write`
at that instant, held to `write` alone (MP-6-2, `delegatedCollections`). A
grant that expires while the call waits on its locks does not count. An agent
pickup refused this way answers
`DELEGATION_WIDENS`, in `mintDelegation`'s own words, before anything is minted
(`claimantMayWork`, `pickup-authority.ts`; `heartbeat.ts`; `handback.ts`;
`tests/runtime/grants-at-locked-instant.test.ts`).

`decide.ts` once opened the task's envelope before acquiring its locks, a
write before the lock set. Two approvals racing one task both found no
envelope, both inserted, and the loser met `duplicate key value violates unique
constraint "task_envelopes_task_open_idx"` instead of the typed
`GATE_ALREADY_DECIDED` it had earned. The gate race proof caught it. `decide`
now creates the envelope under the locks, and the discovery pass before them
only reads.

## The interfaces L3 consumes

Import from `packages/core-runtime/src/index.ts`, which is the pinned surface.

```ts
propose(tx, ProposeRequest): Promise<RuntimeResult<Proposal>>
decide(tx, DecideRequest): Promise<RuntimeResult<Decided>>
decideAsAgent(tx, Delegation, { collection, taskId }): Promise<RuntimeResult<never>>
queue(tx): Promise<readonly QueueEntry[]>
pickup(tx, PickupRequest): Promise<RuntimeResult<PickedUp>>
handback(tx, HandbackRequest): Promise<RuntimeResult<HandedBack>>
cancelAndClassify(tx, { lineageId, reason }): Promise<RuntimeResult<readonly Classification[]>>
restart(tx, RestartRequest): Promise<RuntimeResult<Restarted>>
heartbeat(tx, HeartbeatRequest): Promise<RuntimeResult<Renewed>> // claimant: 'agent', required
replayRecordedTransitions(tx): Promise<readonly Classification[]>
classifyUnderLocks(tx, ClassifyRequest): Promise<Classification>
```

```ts
interface ProposeRequest {
  taskId: string;
  collection: string;
  proposedByActorId: string;
  subjects: readonly Subject[];
  purpose: string; // the slug shape `delegations.purpose` carries
  maximumMinor: number; // finite, positive, in minor units
  currency: string;
  payload: Record<string, unknown>;
  step: { kind: string; payload: Record<string, unknown> };
  expiresAt: Date;
  lineageId?: string; // absent opens a lineage; present adds a version
}
interface Proposal {
  lineageId;
  versionId;
  version: number;
  runId;
  stepId;
  evidencePackId;
  gateId;
  payloadDigest: string;
}

interface DecideRequest {
  gateId;
  versionId; // the exact version, compared and never trusted
  decidedByPersonId;
  decidedByActorId;
  subjects;
  collection;
  decision: 'approve' | 'reject' | 'request_changes';
  note: string;
  signingKey: SigningKey;
  capId: string;
}
// Narrow on `decision` first. The four handles exist on the approve branch only.
type Decided =
  | (DecidedCommon & {
      decision: 'approve';
      envelopeId;
      reservationId;
      attemptId;
      heldMinor: number;
    })
  | (DecidedCommon & { decision: 'reject' | 'request_changes' });
interface DecidedCommon {
  decisionId;
  gateId;
  versionId;
  hash: string;
}

type PickupRequest = AgentPickupRequest | PersonPickupRequest;
interface AgentPickupRequest {
  claimant: 'agent'; // required; a person's pickup names 'person'
  reservationId;
  agentActorId;
  authorisedByPersonId; // the delegating person, named by the authorisation
  mintedByActorId; // their acting identity, never the agent's
  collection: string;
  leaseSeconds: number;
}
interface PickedUp {
  leaseId;
  fence: number;
  delegation: MintedDelegation;
  reservationId;
  attemptId;
  taskId;
  runId;
  versionId;
  expiresAt: Date;
  declaredIncompleteness: readonly string[];
}

interface SuccessorRequest {
  proposedByActorId; // whose authority the caller checked, not this package
  purpose: string;
  maximumMinor: number; // inside the cap behind the envelope
  currency: string; // the currency that envelope holds
  payload: Record<string, unknown>;
  step: { kind: string; payload: Record<string, unknown> };
  expiresAt: Date;
}

interface HandbackRequest {
  leaseId;
  fence: number; // the fence it believes it owns
  outcome: 'completed' | 'failed' | 'dropped';
  dropCause?: 'provider_unavailable' | 'connection_lost'; // T3e1, with `dropped`
  report: Record<string, unknown>;
  actualMinor: number | null; // null is this head's honest answer
  successor?: SuccessorRequest; // optional: absent settles and proposes nothing
}
interface HandedBack {
  leaseId;
  reportId; // the durable report this handback stored
  reservationId;
  attemptId;
  reservationState: 'actual' | 'abandoned' | 'held' | 'quarantined';
  classification: Classification | null;
  envelopeHeldMinor: number;
  envelopeActualMinor: number;
  successorVersionId: string | null; // all four null when none was asked for
  successorGateId: string | null;
  successorRunId: string | null;
  successorStepId: string | null;
}
```

**The operands on the command surface.** On `task.pickup` and `task.heartbeat`,
for a person and an agent alike, a present `leaseSeconds` must be a whole number
of seconds from 1 to 3600. `null`, a fraction or anything else is
`FIELD_VALUE_INVALID` 422. Leaving it out gives 15 minutes, for a pickup and a
renewal alike (`readLeaseSeconds` and `DEFAULT_RENEWAL_SECONDS` in
`commands/tasks-lease.ts`, `DEFAULT_LEASE_SECONDS` in
`commands/tasks-pickup.ts`). A present handback `report` must be an object.
`null`, an array or a string is `FIELD_VALUE_INVALID` on both prefixes (the
report check in `settle`, `commands/tasks-handback.ts`). The pickup's brief
lists `excludedOperations` as `{ operation, reason }` pairs (`exclusionsFor`,
`commands/tasks-pickup.ts`), and its `handbackShape` names the operands
`task.handback` reads (`handbackShapeFor`, `commands/pickup-handback-shape.ts`).

### Refusal codes, as L3 registered them

`RuntimeRefusalCode` is read off the refusal register's rows marked `runtime`
(`packages/core-records/src/register.ts`). Each row carries its HTTP
status, and `statusOf` in the same file reads that column, so a runtime code is
declared once. `SUGGESTED_STATUS` (`core-runtime/src/refusals.ts`) is a view
derived from those rows. Nothing in production reads it, and the tests that
census the runtime's codes keep it exported. `fromReasoned`
(`commands/refusal.ts`) gives a runtime refusal the shape of authority's and a
delegation's, reason then fix. Each operation's refusals, with their routes, are in
[API.md](API.md#the-operations-l4s-runtime-made-possible).

| Code                             | Status | Caller-visible                                                 |
| -------------------------------- | ------ | -------------------------------------------------------------- |
| `PROPOSAL_SUPERSEDED`            | 409    | yes, re-read and decide the live version                       |
| `EVIDENCE_MISMATCH`              | 409    | yes                                                            |
| `GATE_NOT_FOUND`                 | 404    | yes                                                            |
| `GATE_ALREADY_DECIDED`           | 409    | yes, the loser of a decision race                              |
| `GATE_EXPIRED`                   | 410    | yes                                                            |
| `LINEAGE_TERMINAL`               | 409    | yes                                                            |
| `CHANGE_ROUNDS_EXHAUSTED`        | 409    | yes                                                            |
| `BUDGET_UNAVAILABLE`             | 409    | yes, this envelope has no room                                 |
| `BUDGET_EXHAUSTED`               | 402    | yes, the cap behind it has none                                |
| `PROPOSAL_SCOPE_EXCEEDED`        | 422    | yes                                                            |
| `LINEAGE_NOT_ON_TASK`            | 409    | yes, the lineage is another task's                             |
| `CAP_BINDING_MISMATCH`           | 409    | yes, the envelope's cap, and its currency, is the cap          |
| `ACTUAL_EXPENDITURE_UNSUPPORTED` | 422    | yes, this head observed no spending                            |
| `SUCCESSOR_OUT_OF_BOUNDS`        | 409    | yes, cap, currency or rounds                                   |
| `RESERVATION_NOT_CLAIMABLE`      | 409    | yes, one answer for none, unapproved and already picked up     |
| `LEASE_HELD`                     | 409    | yes, two held reservations on one task                         |
| `LEASE_NOT_OWNED`                | 403    | yes, a stale or foreign fence                                  |
| `LEASE_EXPIRED`                  | 410    | yes                                                            |
| `SCOPE_NOT_GRANTED`              | 403    | yes                                                            |
| `TRANSITION_NOT_PERMITTED`       | 409    | yes, restart of a live, completed or already restarted lineage |

`decideAsAgent` returns L2's `DELEGATION_EXCLUDES_DECISION`, which L3 registered
from AUTHORITY.md's table. It is not re-derived here.

`RESERVATION_NOT_CLAIMABLE` gives the same two sentences whether the reservation
does not exist, has no approval behind it, or is already picked up by another
live lease (`NOT_CLAIMABLE_REASON` and `NOT_CLAIMABLE_FIX`, `pickup.ts`;
`claim`, `commands/tasks-pickup.ts`). The holding lease is never named.

A trashed task's work is not queued, and a pickup of its reservation answers
exactly as an unknown reservation does (`RESERVATION_NOT_CLAIMABLE`, the two
fixed sentences). `queue`, pickup's discovery and its re-read under the locks
each read only a live task (`deleted_at is null`, `pickup.ts`), so a trash that
commits while a pickup waits on the task lock is caught too. Cancellation still
reaches the lineage, so its hold can be released, and restoring the task brings
the work back (`tests/runtime/trashed-task-work-and-notes.test.ts`).

`LEASE_HELD` is reachable. Two lineages approved on one task, under an envelope
an earlier handback left open, give two held reservations, and the second pickup
meets the first one's live lease (the note beside `UNPRODUCED_CODES` in
`core-records/src/register.ts`; `tests/commands/lease-held-reach.test.ts`). Its reason
still names the task (the `LEASE_HELD` refusal in `pickup`, `pickup.ts`).

`LEASE_NOT_OWNED` for a lease the caller does not hold, on heartbeat and
handback, is a constant that echoes neither the presented lease nor the fence
(`notOwned` in `heartbeat`, `heartbeat.ts`; in `handback`, `handback.ts`, "no
such lease in this business" and "the named lease is not this caller's").
A stale or superseded fence on a lease the caller does hold still names the
lease and the fences (`fenceVerdict`, `handback.ts`).
`DELEGATION_OUT_OF_PURPOSE` for a call on another resource names the
delegation's own scope and not the presented one (`checkDelegatedAuthority`,
`authority/delegations.ts`).

## Why the money is two columns

`task_envelopes` carries `held_minor` and `actual_minor` separately, and the
reservation's terminal state is `abandoned`, never a zero `actual`. A released
hold that wrote `actual_minor = 0` would be a claim that the work ran and cost
nothing. Nothing in this head runs, so that claim would be an invention. The
handback refuses it first: any `actualMinor` is
`ACTUAL_EXPENDITURE_UNSUPPORTED` 422 before the first write (`handback`,
`handback.ts`). Storage refuses it second. `reservations_actual_only_when_actual`
makes carrying a number and being `actual` the same fact, so it refuses a number
on an `abandoned` row. Since migration 0026, Nathan's approved backstop,
`reservations_first_head_no_actual` (`check (state <> 'actual')`, like
`planned_steps_undispatched`) refuses an `actual` row in this head, and
`reservations_actual_positive` refuses a zero or negative actual in any head
(`migrations/0026_reservation_first_head_no_actual.sql`;
`tests/runtime/storage-backstop-migrations.test.ts`).

`BUDGET_UNAVAILABLE` and `BUDGET_EXHAUSTED` are separate because a caller told
the wrong one raises the wrong ceiling. The first is the task's envelope, the
second is the cap behind it. Since the propose-time check above, a proposal
reaches decide already inside both rooms, so at decide these arise only when the
envelope's or the cap's room shrank after the proposal, or, for
`BUDGET_UNAVAILABLE`, when there is no cap to judge against.

`core-runtime/src/budget.ts` is the one cap-sum source: decide's preflight,
`reserve`, and handback's successor bound (`withinBounds`,
`core-runtime/src/handback.ts`) all read `capCommitted` and test room with
`exceeds`. It also holds the envelope and cap verdicts (`envelopeVerdict`,
`capVerdict`) and the task's open envelope (`openEnvelopeOf`). A missing cap is `BUDGET_UNAVAILABLE` at preflight and at
`reserve` alike, because a ceiling that cannot be read is not room (thermo O2,
lead ruling, fail closed).

Both checks compare exact minor units. The totals and limits come from SQL as
text and are compared as `bigint`, so a valid cap above 2^53 is never exceeded
through rounding (`budgetRoom` in `core-runtime/src/decide.ts`, `exceeds` in
`core-runtime/src/budget.ts`). The response converts fields such as
`heldMinor` to numbers separately.

Storage holds the cap ceiling as well, since migration 0025 (constraint
`budget_caps_ceiling`). Whichever path wrote the rows, the committed total under
a cap, `sum(held_minor + actual_minor)` over every envelope drawing on it, never
exceeds `limit_minor` at commit. Deferred constraint triggers on
`task_envelopes` and `budget_caps` claim the cap row by rewriting its limit
unchanged, then sum. Under read committed, a competing transaction waits,
re-sums and is refused `23514` (`check_violation`, `budget_caps_ceiling`). Under
repeatable read or serializable, a transaction whose snapshot predates a
competing commit is refused `40001` (`serialization_failure`) and must retry in
a fresh snapshot, so at those levels two concurrent raises under one cap
serialise even when they would fit together. The app runs at read committed
(`withBusiness` begins every transaction at that level, whatever the login's
default) and nothing in it retries `40001`. Only a write that can
raise the total is checked: a nonzero insert, a growing total, a move to
another cap, or a falling limit. The command refuses first with a reason, and
storage refuses second (`tests/runtime/cap-storage-backstop.test.ts`).

Since migration 0029 the backstop also fails closed. The trigger reads the cap
under the tenancy setting the transaction holds at commit, and the application
role may clear `app.business_id` or set it to another business after its write.
If the cap row cannot be read at commit, the commit is refused
`budget_caps_ceiling` whether or not the total fits. A ceiling that cannot be
read is not room, the same rule as `BUDGET_UNAVAILABLE` above
(`budget_caps_ceiling_holds`, `migrations/0029_cap_ceiling_fails_closed.sql`;
`tests/runtime/cap-ceiling-fails-closed.test.ts`). A transaction that
keeps its setting, as every command path does, is judged as before.

Migration 0031 checks the rule once against rows already written. A database
carrying a cap committed past its limit through the hole 0029 closed refuses the
upgrade `budget_caps_ceiling`, naming one such cap and its business, changes no
row, and
does not record 0031, because a file and its ledger row commit together
(`scripts/db-migrate.mjs`). The owner resolves the total and migrates again
(`migrations/0031_upgrade_guards.sql`;
`tests/runtime/upgrade-guards.test.ts`). 0031's loop revokes
TEMPORARY from every login in the application group that still exists when it
reaches it; a login dropped while the loop runs is skipped rather than failing
the upgrade (FR8-0031). Migration 20261012052116 repeats it for every role that
holds the group through another role, and for that middle role.

**Upgrading a running install.** The migration runner locks every table in
`ops` and `public` first, with each lock wait bounded to 5 s, then refuses to
apply a pending migration while any other client session (the API, GoTrue, a
`psql`) is active, in a transaction or holding a lock. It names each by pid,
login, application, address, start, state and locks, and changes nothing
(`MigrationRefused`, `tenancy/migrate.ts`;
`tests/tenancy/migration-runner-guard.test.ts`). An idle session with no
transaction and no lock, such as a pooler's, passes. A lock wait that times out
is retried, three attempts 10 s apart, then refused (`MigrationLockTimeout`). Stop the API and GoTrue, run
`pnpm db:migrate`, and start them again. With nothing pending the check does not
run. An upgrade run is all or nothing: `db:migrate` applies every pending
migration in one transaction, so a refusal (another session connected) or a
failed migration leaves the database at the version it started at, with no
ledger row added (SOL-FR6-2, `applyMigrations`). A migration file holding a
statement PostgreSQL will not run inside a transaction block (`CONCURRENTLY`
forms, `VACUUM`, `DISCARD ALL`, any `REINDEX` or `CLUSTER`, and the others
DATA.md lists), or one that would end the transaction, is refused before
anything runs (FR9-GUARD). A failed migration's error ends
`Nothing was applied; the database is still at <version>.` Where a migration
header says a failing install stays at the version before it, that is the
version the run started at. A failed run's error names the ledger's last
version, whatever list was passed. If a statement ends the run's transaction,
the runner stops at once with
`migrate: <version> ended the run's transaction on: <statement>`: work before it
may be committed, so read `ops.schema_migrations` and the schema before running
again. Ship an `ALTER TYPE ... ADD VALUE` and the first use of its value in
different releases: an upgrade that holds both fails and rolls back. When
anything is pending, the
runner's role must be a superuser or in `pg_read_all_stats`, or it refuses
(`MigrationRoleCannotSee`): a role that cannot read every session could not
tell that nobody else is connected. An idle API or GoTrue may hold no connection between requests, so the check
cannot tell a stopped application from an idle one: the stop is the operator's
step, and a script that upgrades must do it itself. See
[DATA.md, "Upgrade"](DATA.md#upgrade).

The cap is a ceiling in one currency. When `task.decide` approves, it refuses a
version whose currency differs from the cap's, or from that of the task's open
envelope, with `CAP_BINDING_MISMATCH` before the first write (`budgetRoom`).
`openEnvelope` checks again at the write that binds them. Storage holds the
binding too, since migration 0024. The envelope's `(business_id, cap_id,
currency)` references the cap's `(business_id, id, currency)`
(`task_envelopes_cap_currency_fkey`). So an envelope in another currency cannot
be written, and a cap's currency is fixed once any envelope draws on it
(`migrations/0024_cap_envelope_currency_binding.sql`). `SUCCESSOR_OUT_OF_BOUNDS`
is the same check for a handback's successor.

## Why a lapsed gate reads expired but stays pending

Nathan decided this on 23 September 2026: show expired on read, and preserve
the stored record. Nothing writes `expired` to `gates.state`. There is no timer
and no migration, and no historical row is rewritten. A gate that passes its
deadline undecided stays stored as `pending`.

- **Decide refuses.** It answers `GATE_EXPIRED` 410 and writes no
  decision (G06, `core-runtime/src/decide.ts`).
- **Reads project it.** `task.read` derives `state: 'expired'` and
  `expired: true` in the proposals read
  (`core-commands/src/reads/proposals.ts`). The page therefore sees the same
  answer the refusal gives.
- **Both use the database clock.** `decide` reads `clock_timestamp()` once,
  after it acquires its locks (`lockedInstant`, `core-runtime/src/clock.ts`),
  so a decide that waited on a lock past the deadline is refused. The read
  uses `statement_timestamp()`, the instant its own statement starts, so a
  read that waited on a lock first judges the gate after that wait. Neither
  uses the application's clock.
- **The boundary is inclusive.** `expires_at` at or before the clock is
  expired on both sides, so at the deadline instant the read says expired and
  the decide refuses.
- **Only an otherwise pending gate expires.** An approved, rejected,
  changes-requested or superseded gate reads its stored outcome after its
  deadline.

The cases are `tests/reads/gate-expiry.test.ts`, which crosses the deadline
on the database clock through the production propose path, and
`tests/surfaces/proposal-expired.test.tsx`.

The deadline itself has a ceiling, set by the second owner decision of 23
September 2026. `expiresInSeconds` is at most 604800, seven days, on `task.propose`, on
the handback successor and on `task.restart`, all through one `expiryFrom`.
Over it is `FIELD_VALUE_INVALID` 422 and nothing is written
(`tests/api/expiry-bound.test.ts`; the inputs are in
[API.md](API.md#the-operations-l4s-runtime-made-possible)).

## A decision is verified before a read returns it

`task.read` verifies every decision it returns before it answers.
`readTaskProposals` (`core-commands/src/reads/proposals.ts`) calls
`readVerifiedProjection` (`core-commands/src/reads/verified-decisions.ts`). The
read walks the business's decision chain from genesis to the newest decision it
returns. For each row it recomputes the payload digest from the stored JSON,
then checks the signature and the link hash (`verifyChain`,
`core-runtime/src/signing.ts`). Each row is checked under its own link version,
1, 2 or 3, which its signed payload names (`linkVersionOf`), and under the key
its `signing_key_id` names. After the chain holds, the read compares each row's
columns with its own signed payload (`boundColumns`). It then checks the
decisions against what the gates and lineages record (U1, `missingDecisions`). A
decided gate has the one decision that moved it, a decision's gate is in the
state that decision produced, a gate-rejected lineage has its rejection, and no
gate reaches a round its requested changes do not account for.

A decision that does not verify fails the read. So do stored decisions when no
key is configured. The failure is `DecisionIntegrityError`, code
`DECISION_INTEGRITY`. Over HTTP it is a fault, 500 with fixed words and no task
in the body (`ReadIntegrityFault`, `reads/dispatch.ts`), not a refusal.
Verifying writes nothing, and the stored rows stay as they were found.
`tests/reads/verified-decisions.test.ts` and
`tests/reads/decision-integrity-read.test.ts` tamper as the database owner and
assert each failure, and that a clean read changes nothing.

A signature verifies only in the spelling `sign` writes, 64 lowercase hex
characters. An uppercased signature, or one with anything appended, fails
before it is decoded (`verify`, `signing.ts`). `canonicalise` writes an own
`__proto__` member like any other key, at every depth, so the digest covers
it. A stored payload that is not a JSON object declares no link version
(`linkVersionOf`) and answers `DECISION_INTEGRITY`
(`tests/reads/decision-signature-read.test.ts`).

The chain and the gate and lineage facts it is checked against are read in one
statement, so they are one snapshot (`readSnapshot`). The read runs
read-committed, where each statement sees what was committed when it began. A
chain read before a `task.decide` commits and a gate read after it would find an
approved gate with no decision and fault on intact evidence. One statement
answers the old view or the new one. Nothing else changes isolation or takes a
lock. `tests/reads/decision-snapshot.test.ts` pauses the read, commits a real
`task.decide` on another connection, and checks that the read answers without
`DECISION_INTEGRITY`. It covers the first decision on a pending gate and a later
decision on a lineage that already has one. A missing decision still fails the
same read.

The proposal read takes its versions, gates and reservations in that same
statement (`readVerifiedProjection`), so one answer never shows a gate `pending`
beside its own verified decision. `tests/reads/projection-snapshot.test.ts` and
`tests/surfaces/proposal-snapshot.test.tsx` assert that relation and the
decision controls the page draws from it.

Its limits:

- A v1 row's link covers its id, sequence, gate, version, decision, deciding
  person, payload digest and signature, and not its round, decision time,
  lineage, acting identity, evidence digest or key id (`decisionLink`,
  `signing.ts`). v2 and v3 links cover those too, but the link hash is unkeyed.
  On v1 and v2 rows the signed payload does not hold the round, time, lineage,
  acting identity, id, sequence or previous link, so a writer with owner access
  who recomputes every later link can change them and the read still verifies.
  v3 signs them, and the read compares each with the payload. On every version
  the gate, version, decision, deciding person and evidence digest are compared
  with the signed payload. The read labels each decision with its `linkVersion`
  and the `signedFields` its signature covers. v1 and v2 rows are verified as
  they are and never rewritten.
- U1 compares the decisions only with gate and lineage state. Removing the
  newest decision is caught while its gate, its lineage or a later round still
  records the outcome. A writer with owner access who removes it and also
  returns the gate to `pending`, with the lineage live and no later round,
  leaves a chain and facts that agree, and the read does not see it.
- The verifier resolves each row's key id, so a chain that spans a key change
  can verify. The read's resolver holds only the configured key
  (`configuredKeys`, `proposals.ts`), so a row signed under an earlier key id
  fails the read as an unknown signing key. Retaining an older key is a
  configuration change this head has not made.
- The read binds each returned decision's signed evidence digest to what it
  shows. The gate must still carry the decision's version and that version's
  pack, the pack's stored digest must equal the signed one and its body must
  still hash to it, and the body's version, lineage, ceiling and currency must
  match the version row. Anything else is `DECISION_INTEGRITY`
  (`unboundEvidence`, `verified-decisions.ts`;
  `tests/reads/decision-evidence-binding.test.ts`). The version and pack
  rows themselves stay mutable: the read detects a change, it does not prevent
  one. Since migration 0030 storage also stops the application role moving a
  decided gate to another version or pointing a gate at another version's pack.
  The read check remains for a writer with owner access: the integrity suite's
  case (c) now proves it with the owner's move, the gate's triggers off.

## Why the lease is fenced

The fence is the identity of the claim, not of the task, and it is monotonic per
task under the task lock. A holder whose lease was replaced presents the old
fence and nothing changes. It gets `LEASE_NOT_OWNED` on a superseded or
mismatched fence, and `LEASE_EXPIRED` when the lease itself is over. Its report can be retained
separately, but it cannot settle the replacement's work.

Handback and pickup judge lease expiry on the database clock, read once their
locks are held (`lockedInstant`, `clock.ts`), not on `now()`, which is when the
transaction began. A command that waited on a lock past a lease's expiry treats
the lease as expired. Handback retains the report and refuses `LEASE_EXPIRED`,
and pickup fences the lease and classifies its hold. A new lease's expiry is
that instant plus the requested seconds, truncated to milliseconds.

The expired lease pickup fences may be another reservation's on the same task.
Pickup then classifies that lease's hold `lease_expired_and_fenced` in the same
transaction, with the lease as the cause, rather than leaving it counted until
a restart replay. The task's live leases, their held reservations and those
holds' envelopes, caps, runs and lineages are part of pickup's rediscovered
lock set (`covered`), so a lease that appears between discovery and the locks
rolls the pickup back for one retry (`pickup`, `pickup.ts`;
`tests/runtime/decide-cancel-revoke-races.test.ts`).

Leases end through `endLease` in `recovery.ts`, as `released` or `expired`, and
only a live lease is ended. One already ended keeps the end and the
`released_at` it had.

A runtime invariant that does not hold, such as a statement that must return a
row and returned none, throws `RuntimeInvariantError` (`only.ts`). That is never
a refusal. It aborts the transaction.

A handback names a lease, not a task. The agent envelope reads the task from the
lease before the delegation check (`namedTaskId`,
`commands/agent-authority.ts`), so a handback naming a lease on another task is
outside the one-task purpose and is refused `DELEGATION_OUT_OF_PURPOSE` before
any handback write (matrix case (i),
`tests/acceptance/role-case-matrix.test.ts`). `LEASE_NOT_OWNED` stays the answer
for a stale fence on the agent's own task.

**Superseded work cannot settle.** Proposing a new version retires the
superseded version's live lease and delegation in the same ordered lock set. The
lease is released and the delegation revoked (`lockProposal` and
`proposeUnderLocks`, `propose.ts`; `retireWork`, `recovery.ts`). Under its full
lock set, `handback` then checks that the lease still binds a live version on a
live lineage. If the version was superseded, or the lineage is no longer live,
it keeps the report as `retained`, refuses `LEASE_NOT_OWNED` naming the cause,
and settles nothing (the binding check after the fence checks in `handback`,
`handback.ts`). `tests/runtime/lifecycle-stale-handback.test.ts` holds four
cases, with and without a successor.

**A retired or narrowed agent's late report is still kept** (T4 lines 76 and 78,
runtime review C2, ROOT-NARROWED-REPORT-RULING,
ROOT-GRANT-EXPIRY-INTAKE-RULING). Supersession, cancellation, settlement and
plain expiry leave the original agent's credential answering to no live
delegation, so the agent entry refuses its new handback `DELEGATION_NOT_LIVE`
before `handback` is reached. A narrowed agent's handback answers
`DELEGATION_NARROWED`. The refusal and its status stand, and an evidence-only
intake keeps the report (`retainLateHandback`, `commands/agent-late-handback.ts`).
The credential must name a delegation of this business and this authenticated
agent, and it must be narrowed or no longer live for the reason the refusal
gave:

- For `DELEGATION_NOT_LIVE`, the delegation is revoked, settled or expired
  (`resolveHistoricalDelegation`, `authority/delegations.ts`).
- For `DELEGATION_NARROWED`, there are two cases. In the first, the delegation
  carries an unsettled, unexpired `authority_lost` revocation (R-B), and that
  recorded cause stands (`resolveHistoricalDelegation`). In the second, the
  delegation is still live, but the delegating person's `write` grant covering
  the task has since lapsed, by expiry or otherwise. The intake then runs only
  when `resolveHistoricalDelegation` finds nothing, and it has its own binding
  check. `narrowedOnLease` reads the task from the presented lease, with no
  fallback. A lease outside this business names no task, and nothing is kept.
  `resolveNarrowedDelegation` resolves the credential as live through
  `resolveDelegation`'s own binding (this business, this authenticated agent,
  this credential digest). It then runs `checkDelegatedAuthority` for
  `task.handback`'s collection and action on that task, and returns the
  delegation only when the check answers `DELEGATION_NARROWED`. The check
  reaches that answer only after the decision exclusion, the purpose's
  collection and action, and the one-task ceiling have passed. The caller's
  refusal code is recomputed, never trusted. Nothing is revoked, no
  `authority_lost` cause is written, and the delegation stays live. A lease on
  another task answers `DELEGATION_OUT_OF_PURPOSE` first, because the delegation
  is live, and retains nothing.

The presented lease and fence must then be that delegation's exactly: the lease
names that delegation, this agent holds it, and the fence is the one it was
issued (`retainHistoricalReport`, `handback.ts`). One `retained` row naming the
refusal is appended, beside the refused audit row. No lease, delegation, run,
attempt, reservation, gate, envelope or successor is written, and nothing is
read back to the caller. A wrong lease, fence or credential, another agent's
credential, another business, a heartbeat, any other call and any other refusal
retain nothing. The intake keeps only an otherwise valid report, and one that
reports actual expenditure is not valid. The agent entry refuses a non-null
`actualMinor` `ACTUAL_EXPENDITURE_UNSUPPORTED` 422 among its operands, before
it reads authority (`parseOperands`, `commands/agent-operations.ts`), so that
handback never reaches the intake. A null `actualMinor` is the same request as
none and is kept. A refused or settled handback's replay is answered from its
register row and retains no second row. The same identity with other operands is
`OPERATION_ID_REUSED`, and only a new operation id is a new late report. A fault
after the retained row rolls back the row, the register row and the audit row
together. `tests/runtime/historical-handback-intake.test.ts` holds the retired,
narrowed and grant-expired paths over HTTP, each with a handback carrying
`actualMinor: 1` that retains nothing.

**Both command entries retry once.** The agent entry (`executeAgentCommand`,
`commands/agent-envelope.ts`) and the person entry (`executeCommand`,
`commands/envelope.ts`) share one retry, `retryOnce` in `commands/envelope.ts`,
on the `isRetryableViolation` predicate (`register-store.ts`). The predicate
admits a lost identity claim (`operations_identity_key`), a lost unique-value
claim (`record_unique_values_claim_idx`), a deadlock victim (`40P01`) and
`AffectedSetChanged`. A deadlock victim was rolled back whole by the server, so
it is retried once, like a lost unique race, and a second one faults
(`tests/commands/unstorable-values-direct-callers.test.ts` holds the retry). The
identity case is the one an agent reaches. A same-operationId retry in flight
behind its original waits at the envelope's door (`enter`, #932), then reads
the committed register row and replays it; `operations_identity_key` is the
backstop, and its loser's whole transaction rolls back and the retry replays
(DB-PROOF-GAPS-B F1, `tests/runtime/l6-schedules.test.ts` "W02 (b)").

**A trash can deadlock, and the retry answers from the winner's commit.**
`trashSubtree` (`tasks/trash.ts`) locks the rows it walks in id order, but that
orders only its own locks: the envelope has already locked the root, and a move
or reparent its target, outside that order. So nested trashes, or a trash
against a move, reparent or restore, can deadlock. The server rolls the victim
back whole, and the envelope's one `40P01` retry answers from what the winner
committed: a nested trash applies without the winner's batch
(`tests/commands/placement-case-and-restore.test.ts`, R4-RUNTIME-7).

Discover, lock and recheck is one module, `core-runtime/src/rediscovery.ts`.
`lockRediscovered` discovers without locks, takes the complete set in
`LOCK_ORDER`, discovers again and judges the two by the site's rule
(`RecheckRule`): `exact`, or `covered`, where a set that only shrank goes on
(N1). It returns the locks or throws `AffectedSetChanged`, the one type the
person entry retries once. Replay, cancellation (`covered`), authority loss,
`task.propose`, a rejecting `task.decide` (`covered`) and `task.pickup`
(`covered`) use it, and
`grant.revoke` uses its `requireUnchanged` for the dependents it reads inside
the authority-loss classifier. The thermo H6 recheck-rule parameter, deferred
with ARCH candidate 4, is `RecheckRule`; `classifyAll` was already shared.
`tests/runtime/rediscovery-pin.test.ts` pins the statement order at the
propose, cancel, delegation-revoke, replay and grant-revoke sites. The decide
and pickup sites are not pinned there.

So `cancelAndClassify`, `classifyAuthorityLoss` and `replayRecordedTransitions`
raise `AffectedSetChanged`, and so do `task.propose`'s live-work recheck
(`lockProposal`, `propose.ts`), a rejecting `task.decide`'s held-set recheck
(`decide.ts`), `task.pickup`'s recheck of the task's live leases (`pickup.ts`)
and `grant.revoke`'s dependent-attempt recheck
(`revokeGrantAsManager`, `commands/authority-controls.ts`). `task.handback`'s
lease-binding recheck (`handback`, `handback.ts`) throws the same type but is
not this pattern. It compares a different read, after the fence verdict. A
propose that meets a pickup of the superseded hold, or a revocation that meets a
handback of a dependent lease, retries once at the person entry. The handback recheck is a
consistency guard that no schedule reaches, because nothing in this head
rewrites the lease's reservation, its version or that version's lineage. It
costs at most one extra attempt, at either entry.
`tests/runtime/retry-gaps.test.ts` holds the three rechecks.

`task.propose` and a rejecting `task.decide` recheck the holds their versions
own under the locks (thermo O3). An approval of the superseded version that
commits between a proposal's discovery and its locks costs one retry, where
before it was an unretried lock-order fault. `task.propose`'s recheck also
covers the live version and the task envelope, as well as their work and holds,
so a version proposed and approved in that window costs one retry as well
(`lockProposal`, `propose.ts`). A rejection's recheck is a
consistency guard, since no command opens a hold on a lineage whose gate is
pending. A rejection racing an approval of the same gate therefore costs one
bounded retry before the same `GATE_ALREADY_DECIDED` answer (F-A4-1, accepted
as is); the recheck right after the locks stays the rule.
`tests/runtime/o3-held-recheck.test.ts` holds both. Of the agent's
`AGENT_SURFACE`, `task.handback` and `task.pickup` reach a thrower. Admitting the type
gives the agent no cancellation authority and adds no command retry at startup.

A second loss reaches the caller as a fault. The person entry then writes one
`failed` audit event in a transaction of its own, which is not a command
attempt. A payload with no canonical form still leaves its `failed` event,
carrying the all-zero payload digest (`failedDigest`, `commands/envelope.ts`).
The agent entry writes none. A second `operations_identity_key` loss is
not reachable by a schedule. The retry reads the register by the constraint's
exact key, and the register is append-only, so the retry replays the first
winner. `tests/runtime/retry-bounds.test.ts` forces a person `task.cancel` to
lose its discovery twice and asserts two command attempts, one failed-audit
transaction and nothing committed. Its agent double collision is a staged
control. The test commits and then removes a register row under the append-only
trigger's bypass, a state no schedule produces.

**An abandoned hold is replaced, never revived** (R5). At pickup, a hold may have
ended without settling, because its lease expired or the authority behind it was
lost. If its version is still approved and current on a live lineage, the pickup
replaces it with a fresh hold and a fresh attempt on that version, under the
locks it already holds (`pickup`, `pickup.ts`). The abandoned reservation stays
abandoned. A hold the classifier settled at its calls' spend (`actual`, its
attempt `abandoned`) is replaced the same way. The replacement holds the old
hold less its calls' spend as it stands now, the step's budget that remains
(`remainingOf`, `budget-stop.ts`): a call the classifier counted at its maximum
and that came to less gives that room back. A drop's resume sizes its new hold
the same way (`resume`, `recovery/reconcile.ts`). When the spend used the whole
hold, nothing is left to hold: the run stops at its budget and raises the
AW-05 ask with the old hold as the ceiling and its spend (`stopAtSpentHold`),
and the pickup is refused `BUDGET_UNAVAILABLE`, a refusal that keeps the stop
and its ask. After the consolidated ask there is no ask left to raise: the run
ends (`cancelled`, with no hold to release) and a person is told on the task
(`awaiting_person`, `needs_approval`). The stop is written first, then the
task's lease is met as a pickup meets it (`fenceLiveLease`), then the
claimant's authority is read (`claimantMayWork`) before the refusal commits, so
a caller without it is refused and the rollback takes the stop and its ask
back (`tests/runtime/resume-sizing.test.ts`,
`tests/runtime/resume-sizing-stop.test.ts`). Another holder's live, unexpired
lease refuses the stop `LEASE_HELD`, and the rollback takes it back too; an
expired one is fenced and its hold classified, kept with the stop, as a pickup
would (`tests/pickup/pickup-stop-at-spent-hold-lease.test.ts`). A settled hold, a quarantined one,
or a version already holding elsewhere is refused `RESERVATION_NOT_CLAIMABLE` (`replaceable`). Storage
counts a quarantined hold as active too.

**Correction to the header of migration 0019** (R1-RUNTIME-67). The header of
`migrations/0019_runtime_active_hold_uniqueness.sql` says, at `:17-18`:
"`abandoned`, `actual` and `quarantined` rows are history and do not block a
replacement". That is wrong for `quarantined`. The index the same file creates,
`reservations_one_active_per_version_idx` (`:25-27`), is unique on
`(business_id, version_id)` and partial on `state in ('held', 'quarantined')`.
So a version holds at most one row that is `held` or `quarantined`, and a
quarantined hold blocks a replacement exactly as a live one does. Only
`abandoned` and `actual` rows are history. The index is the rule, and the
paragraph above, where a quarantined hold is refused
`RESERVATION_NOT_CLAIMABLE`, agrees with it. The header is not edited, because
an applied migration's checksum must not change; this note is the correction.

A stale approval (gate not approved, lineage not live, or version superseded) is
refused before any replacement write, in both the expired-lease and the
abandoned-hold branch (`approvalCurrent` in `planClaim`, `pickup.ts`). It now
outranks the classifier's could-not-release answer and a replacement budget
refusal (thermo O6, lead ruling). Its answer is `RESERVATION_NOT_CLAIMABLE` with
its own reason, "the approval behind this reservation is no longer current"
(`approvalNotCurrent`).

The delegation expires with the lease. `pickup` passes the lease expiry as
`expiresAt`. A delegation outliving its lease would be an agent still holding
narrowed authority over work somebody else now owns. The delegation's expiry is
the lease's and is not clamped to the person's earliest grant expiry
(`mintDelegation`, `authority/delegations.ts`). Between the two, the agent is
narrowed, not ended.

## The successor is part of the settlement

T4: "where approval is required, create the successor proposal/run/step/evidence
pack and pending gate in this same transaction through a lock-aware production
proposal writer", and "a fault rolls back work settlement, accounting release,
successor creation and the success receipt together". Both halves are built.

The writer is `packages/core-runtime/src/proposal-writer.ts`. It holds the
version, run, step, evidence-pack and gate writes once, and `propose` and
`handback` both go through it, so the head has one proposal writer rather than
two that drift. It takes the caller's `LockSet` and opens no transaction. It
calls `LockSet.require` for the task and the lineage. When the task already has
a cap and an envelope that a later decision will bind the version to, it
requires those too. It throws if any is missing. That makes the contract's
"helpers receive the already-held lock context" an argument rather than a
comment. It is also why `handback` can create a successor without doing what T4
forbids. It never calls `propose`, which would check the wrong actor's authority
and open a lock set of its own part-way through a transaction that already holds
the lease.

`propose` preallocates the identity of a lineage it is about to open before it
acquires, so the whole set is one ordered call and the lineage lock is never
taken after the reservation locks. T4 calls that "identity preparation, not a
write or approval".

`handback`'s successor input is optional and bounded. Absent is the ordinary
handback, which settles and proposes nothing. Present is refused
`SUCCESSOR_OUT_OF_BOUNDS`, before the first write, unless the ceiling is finite
and positive, fits the room left in the cap behind the envelope, is denominated
in that envelope's currency, and would not be the lineage's third formal round
(G08). `handback` creates the successor after the classification, which is the
order the facts come in. The classification is what makes the old attempt nonclaimable,
and the successor is the work somebody may now approve instead. It is not
approved and it opens no hold. A stale fence never reaches it, because those
paths retain their report and return. So a lease that cannot settle work cannot
propose the next of it either. The successor's ceiling is compared with the
cap's remaining room as exact integers (`bigint`) read from SQL text, so the
check holds above 2^53, as the cap's own does
([Why the money is two columns](#why-the-money-is-two-columns)).

**On the command surface.** L3 carries the successor through `task.handback`
(`readSuccessor`, `commands/successor.ts`). The body's `successor` is read
and checked before the runtime is reached, and `proposedByActorId` is not a body
field. The agent actor of the session proposes it. A body that names it under
either spelling is refused `FIELD_NOT_WRITABLE` (`SUCCESSOR_SERVER_OWNED`). The
expiry is `expiresInSeconds`, optional, read through the same `expiryFrom` as
`task.propose`, so it defaults to the same week and has the same seven-day
maximum. A body naming `successor.expiresAt` is refused `FIELD_VALUE_INVALID`.
The result carries the four successor handles, all null when none was asked for.
The body and the refusals are in
[API.md](API.md#the-operations-l4s-runtime-made-possible).
`tests/commands/handback-successor.test.ts` holds the reading of the body with
no database, and the `task.handback and its successor` block in
`tests/api/task-runtime-routes.test.ts` holds it over HTTP. That block covers no
successor, an in-bounds successor committed with the settlement, a body naming
the actor, and `SUCCESSOR_OUT_OF_BOUNDS` settling nothing.

Inside the runtime, `SuccessorRequest` still carries an absolute `expiresAt`.
The command surface computes that instant on the server from `expiresInSeconds`,
so a caller has one spelling, the same as `task.propose`'s.

## Only the launch releases an effect

AW-08 (`reviewed-output.ts`, migration `0108_reviewed_outputs`). Accepting a
plan lets work run under its lease; it fires nothing. A handback that writes a
successor marks it, in the same transaction and under the handback's locks, as
the reviewed output: one row in `reviewed_outputs` naming the version, its
lineage and the lease whose work produced it. The application may insert and
read the row, never rewrite it, and row security keeps it to its business. A
trigger, after the row so row security answers another business first, checks
the version and the lease's run are both on the named lineage, and the version
is newer than the one the lease worked under: a handback cannot mark another
lineage's version, and no lease marks its own plan. Since 0111 it also checks
the lease's holder proposed the version, so a direct insert cannot mark a
person's version, or another actor's, as an agent's output. Only the lease's own work
is marked: the handback marks the successor it has just written, and `propose`
an agent's revision only when the lease's holder proposed it, so a person's
newer version on the agent's lineage is never marked.

Dispatch reads the mark under its locks, as its `launch` effect-time fact
([The launch is the effect gate](#the-launch-is-the-effect-gate)): a lease
whose version has no mark is `LAUNCH_NOT_DECIDED` before any dispatch mark, so the plan's approval spends nothing outside its
hold. The successor's accept is the launch; its lease dispatches as before.
A person's own lease on a plan is refused the same way: until direct send-live
is built, a person hands their output back and launches it like an agent's.

## What the classifier will not do

`recovery.ts` closes the lifecycle of work that is durably no longer claimable.
The authorised operations that write those transitions call it, and
`classifyUnderLocks` takes no lock of its own because its caller already holds
the complete set.

The classifier revalidates the cause a caller names against the durable rows,
under the locks, before it releases anything: a lineage that is not cancelled does not
support `lineage_cancelled`, and a live lease does not support
`lease_expired_and_fenced`. The release itself is a guarded update that
reports the row it changed, and the envelope subtraction uses that row's own
amount, so a classifier that lost the race writes nothing.

The classifier never abandons spend. Before it releases a hold it reads the
reservation's broker calls (`spentOn`, `recovery/classifier.ts`): settled calls
at their actual, calls still open at their maximum. Above zero the hold settles
`actual` at that spend and the envelope takes it, so the cap counts it once;
only a hold with no spend is `abandoned`. A budget top-up already moved the
spend to date to the envelope's actual (`raiseHold`, `budget-answer.ts`), so a
topped-up hold counts only the spend the top-up did not move: the ask's
ceiling and the top-up less the hold now. Below zero, a call counted at its
maximum came to less, and the envelope gets the difference back. Settled or
abandoned, the stopped hold records its cause and the cause's identity
(`20261004040100_reservation_stop_cause`).

A call open when its hold's spend was counted, by this settle, a top-up or the
end at a budget stop (`budget_stop_ended`), was counted at its maximum. When
it ends lower (settled, released, a person's outcome on its step, or the
provider's proof that nothing happened), it gives the difference back to its
own hold's envelope, once, under the envelope lock its caller takes first
(`giveBack`, `core-custody/src/broker-give-back.ts`). Once the hold is history
the difference comes off the envelope's actual; while a topped-up hold is
still held it goes back onto that hold, so the hold's later settle and its
replacement's size see it once. A hold ended any other way never counted its
calls and gives nothing back (`tests/broker/spend-give-back.test.ts`,
`tests/broker/spend-give-back-late.test.ts`). A call closes once: a call a
provider's proof released or its own answer settled ignores a later answer or
release, and gives nothing back again (`broker-settle.ts`). A hold moves a call
only out of `reserved` or `dispatched`; an answer that comes after the sweep
held it still settles or releases it, since the answer is what happened, and
gives back what its hold counted, as an open call's answer does
(`tests/broker/unknown-call-settled-lower-gives-back.test.ts`). A call released
unsent (a start refused, a sweep) gives nothing back
(`tests/broker/spend-closes-once.test.ts`).
The sweep, a cancel, a lost
authority, pickup's expired-lease replacement and every hand-back, a drop
included, reach this one step (`tests/runtime/classifier-counts-spend.test.ts`).

Startup, elapsed time, a missing claimant and `lease_id = null` are not
abandonment triggers. An approved, unleased, currently authorised reservation
stays held across a restart and stays pickupable. The restart proof asserts
that, then asserts that `replayRecordedTransitions` run on that restart returns
an empty list. Only after a recorded terminal transition does
the same call release it, once, with the cause and the cause's identity on the
row.

A `dispatch_marker` or an `observed` attempt always keeps its full hold, as
`quarantined`, even when the work is otherwise terminal, and 0014's trigger
refuses to let either flag be lowered. Work refusal must never erase a real
liability. The same trigger keeps an attempt's provenance fixed and settles
`actual_minor` and `outcome` once, and 0010's keeps a version's content fixed
and sets `superseded_at` once. `tests/db/storage-triggers.test.ts`
breaks each branch of both on purpose, as the application role and as the
owner.

### Restart recovery at API startup

TRANSACTION-CONTRACT lines 84 and 92: a first-head restart resumes the same
bounded classifier. An API process start or restart is the resume entry. `main`
in `apps/api/server.ts` awaits `recoverDeployment`
(`apps/api/recovery-entry.ts`) after its dependencies and the delegation
credential keyring are validated and before `serve` binds the port. There is no
database-only reconnect callback: if Postgres restarts under a running API, the
replay runs at the API's next start, and nothing polls.

- **Scope.** `RECOVERY_BUSINESS_KEYS`, from the environment or
  `.local/recovery.env`: comma-separated business keys, de-duplicated, each
  resolved on its own through `createBusinessResolver`, or the literal `none`.
  Unset, blank, an empty entry, an entry holding whitespace, `none` beside a
  key, or a key that resolves to no business stops the start with exit 1 and
  names the setting, before any replay (`parseRecoveryScope`,
  `recoverDeployment`). The literal `none` logs that there are no deployment
  businesses and serves. No request, seed, fixture or scan of
  `public.businesses` supplies the set. The administrative connection runs only
  the key lookups.
- **One transaction per business.** Each business runs
  `database.withBusiness(id, tx => replayRecordedTransitions(tx))` as the
  application role, with the tenant set by `set_config(..., true)` inside that
  transaction, one business after another.
- **Failure.** A failed replay, including `AffectedSetChanged` when discovery
  changed under the classifier's locks (`replayRecordedTransitions`,
  `recovery.ts`), rolls that business back. The process exits 1 with
  `restart recovery for business "<key>" rolled back: <reason>`. There is no
  automatic retry: the next normal start runs the replay again in a fresh
  transaction. A business that committed before the failure stays committed
  and has nothing left to replay.
- **Record.** After each commit the server logs `restart recovery: <key>
committed, <n> classified, <r> released, <q> quarantined`. The durable record
  is the classifier's own: `classified_cause` and `classified_cause_id` on the
  reservation, naming the transition another operation recorded. Startup
  invents no person or agent and creates no cancellation, approval, lease,
  attempt, delegation, dispatch mark or spend.

`tests/runtime/recovery-entry.test.ts` proves this through the real
`apps/api/server.ts` process: classification once before readiness, a second
start that subtracts nothing, a failed start that rolls back and a later one
that completes, claimable and unfenced-live holds untouched, a marked hold kept
whole, only the configured business changed, and two racing starts releasing
each hold once (one completes; the other exits 1 on the changed discovery).

## The proofs

`tests/runtime/gate.test.ts`, `tests/runtime/lease.test.ts`,
`tests/runtime/handback-propose-decide-invariants.test.ts`, `tests/runtime/classifier-race.test.ts`
and `tests/runtime/decision-abort.test.ts`, 42 cases, all against a real
Postgres migrated from empty.

**What these cases are and are not.** Each one below states what its own
assertions cover, and nothing here is a claim beyond them. They are executed
source regressions on a local database. They are not a runtime security
certification, not an executed proof of the full 42 obligations, and not
evidence about a restarted browser, API or Postgres process. Where a case
establishes one direction of an obligation, the obligation is named as
partly covered rather than proved.

- The race is forced. The first transaction is held open on a
  barrier and the second is watched into `wait_event_type = 'Lock'` in
  `pg_stat_activity` before the barrier releases. A run that cannot establish
  the interleaving throws rather than passing quietly. It needs a second
  physical connection, because the fixture's pool is `max: 1` and on one handle
  the second caller queues on the _pool_ and never reaches the gate row.
- The stale fence is asserted twice. The refusal carries the right code, and a
  full snapshot of every reservation, attempt, lease and envelope is compared
  before and after. A refusal that still released a hold passes the first
  assertion and fails the second.
- **Two formal rounds, and no third** (G08): each round is a real
  `request_changes` decision and a real new version, the superseded version's
  gate refuses an approval across the round boundary (G04 holding across
  rounds), and the third round is refused `CHANGE_ROUNDS_EXHAUSTED` with no
  decision row written. The lineage stays live, so approving or rejecting is
  still open. The cap bounds rounds, not the decision.
- **Escalate at the bound** (T3a): once the two rounds are used, `task.decide`
  takes `escalate` with a `recipientPersonId` who holds `decide` at business
  scope and is not the assignee. It records who escalated and to whom on the
  gate (migration 0041), writes no decision row, and leaves the gate
  `pending`; from then on `decide` admits only a business-scope decider.
  Before the bound it is `TRANSITION_NOT_PERMITTED`; a recipient outside the
  role, or nobody, is `SCOPE_NOT_GRANTED` naming `recipientPersonId`, with
  nothing written. The inbox follows in the same transaction (INB-1). Open
  decision items on the gate held by anyone outside the business-scope role,
  or by the task's assignee, are withdrawn. Every business-scope decider but
  the assignee, the recipient among them, holds an open one, raised if they
  had none. That includes one granted the role after the gate was raised.
  Four eyes rules the inbox everywhere. No gate raises the assignee a
  decision item. An assignment reconciles each pending gate on the task
  against the new assignee: the new assignee's open decision items withdraw,
  and every other person who decides the gate now holds an open one. That is
  a record-scope decider, or, once the gate is escalated, a business-scope
  decider and the person it was escalated to. A former assignee's withdrawn
  item is reopened, so they are owed it again. Anyone else without one is
  raised one.
- **Rejection is terminal** (G05): the rejected gate takes no second decision,
  a new version in the same lineage is refused `LINEAGE_TERMINAL` on the
  lineage rather than on the gate, and the authorised restart is a new lineage
  with a new version and a new pending gate beside the rejected one, never
  over it.
- **The cap's refusal is the cap's** (W05): an approval larger than the cap but
  smaller than its envelope is refused `BUDGET_EXHAUSTED`, not
  `BUDGET_UNAVAILABLE`, and no total moves. The comparison is exact at any
  valid `bigint` limit: a cap above 2^53, filled to the unit, refuses one more
  unit `BUDGET_EXHAUSTED` (`tests/runtime/cap-exact-and-post-lock-clock.test.ts`,
  which also holds the currency refusal and the decide and heartbeat that
  waited on a lock past their deadline). Storage refuses the same over-ceiling
  commit on any path (`budget_caps_ceiling`, migrations 0025 and 0029,
  including when the cap is hidden at commit), and 0031 refuses to upgrade a
  database already holding such a total.
- **The interruption, both ways** (W01): the same production `propose` and
  `decide` calls followed by a throw at the transaction boundary leave a fresh
  connection zero decisions, envelopes, reservations and attempts; committed,
  the same fresh-connection read finds all four and `replayRecordedTransitions`
  has nothing to do.
- **`acquire` sorts, and that is what is observed**: two transactions each list
  cap, envelope and gate in an order the contract forbids, and in different
  wrong orders. `pg_locks` is asked which table the blocked one is parked on,
  and the answer is `budget_caps`, the class `acquire` reached first, although
  the transaction listed the envelope first. With the sort removed from
  `acquire` the same case reports `task_envelopes`, which is the crossing that
  deadlocks. This covers `acquire` in isolation. It does not establish that
  every handler passes `acquire` its complete set, which is a separate property.
  The e7426eb review found recovery bypassing it, and the case below now holds
  that half.
- **The classifier asserts its caller's locks** (R1): `classifyUnderLocks`
  takes a required `LockSet` and calls `LockSet.require` for the reservation
  and for the envelope whose total it is about to move. A caller holding only
  the task lock throws rather than releasing a hold. This makes "helpers
  receive the already-held lock context" a runtime fact for this helper.
- **The two-classifier race, executed** (R1), in
  `tests/runtime/classifier-race.test.ts`: two backends classify one
  reservation concurrently through `classifyUnderLocks`, each holding the
  complete set through `acquire`, and the second is watched into
  `wait_event_type = 'Lock'` in `pg_stat_activity` before the first commits, so
  the interleaving is observed rather than slept through. Exactly one reports
  `released: true`. The loser reports `released: false` and says another
  transaction classified it first. The envelope's held total falls by the
  hold's amount exactly once and its actual total does not move. This is the
  schedule the earlier structural case could not establish, and it is what the
  e7426eb review's "two classifiers can both read `held`" asked for.
- **The envelope's cap is the cap** (R2): a decision naming a cap the task's
  existing envelope does not draw on is refused `CAP_BINDING_MISMATCH`, and
  the case reads back that no decision row was written and the gate is still
  pending. This covers the binding.
- **The post-write reservation refusal aborts, executed** (R2), in
  `tests/runtime/decision-abort.test.ts`: an owner-installed trigger shrinks the
  envelope this approval opens to below the hold it is about to take. `decide`'s
  preflight passes on the cap alone, `decide` writes the signed decision row and
  the approved gate, and `reserve` then refuses `BUDGET_UNAVAILABLE` under the
  same locks. The call throws, and a new transaction reads back zero
  decision rows, a still-pending gate, no reservation, no attempt, no envelope
  for that task and unchanged business totals. The trigger rewrites a value
  instead of raising, on purpose. A trigger that raised would abort the
  transaction by itself and would prove nothing about what `decide` does with a
  refusal it was handed. With the trigger dropped the same gate approves, which
  is what makes the abort an abort rather than an unapprovable fixture.
- **A lineage belongs to one task** (R3): the refusal is asserted, the other
  task's version is read back unsuperseded, and 0017's composite foreign key is
  asserted separately by moving a run onto another task.
- **Supersession and rejection release their own holds** (R8): the superseded
  reservation is read back `abandoned` with `version_superseded` as its cause
  and the envelope's held total back to zero, in the transaction that
  superseded it and with no replay call.
- **The decision chain is allocated under a lock** (R10): two approvals on
  different tasks and different caps of one business run concurrently and both
  commit with consecutive sequences. This case is what found the chain head
  being read with `order by seq desc` against a text alias, which reused a
  sequence from the tenth decision on.
- **The report is durable** (R4): the settled report is read back by the
  identity the result returned, and a stale fence's report is read back as
  `retained` with the refusal code that retained it.
- **The successor commits with the settlement, or not at all** (R4, T4): four
  cases. The settlement's own transaction is read back holding the report, a
  `pending` gate on the same lineage, version 2 with the successor's ceiling,
  its run, its step and its evidence pack, the superseded old version, and no
  hold on the new version. A successor is work to decide, not work approved. A
  trigger arranged to raise on the successor's version insert, which
  `writeProposal` reaches only after the report, the lease release and the
  classifier have written, leaves neither: no report, no version 2, the lease
  still `live`, the hold still `held`, the run still `claimed` and the envelope
  still carrying the whole hold; with the trigger gone the same handback settles
  and proposes. A successor past the cap, in another currency, at a non-positive
  ceiling, or at a third formal round is refused `SUCCESSOR_OUT_OF_BOUNDS`
  before any write, and the claim is read back live and holding, then settled. A
  stale fence retains its report and creates no successor: the lineage still has
  its one version and its one gate.
- **An expired lease is classified by its owning transaction** (R5): the next
  pickup fences the old lease, the old hold is read back `abandoned` under
  `lease_expired_and_fenced`, a fresh reservation is read back `held` on the
  same still-approved version, and the envelope carries one hold's worth rather
  than two. A second case leaves a fenced lease with an unclassified hold and
  asserts `replayRecordedTransitions` finishes it. Until lane L2-DELEGATION-FIX
  this was unreachable through a command. The delegation expires with the lease
  and `delegations_one_live_per_purpose_idx` does not read expiry, so the spent
  delegation held the slot and the second pickup raised 23505 rather than
  recovering. `mintDelegation` now settles the spent row in the same transaction
  as the fresh hold (AUTHORITY.md, `DELEGATION_ALREADY_LIVE`), so the recovery
  is proved end to end over HTTP as well as in the runtime, with the abandoned
  credential answering `DELEGATION_NOT_LIVE` and the new one working.
- **The schedules go through the command entry** (W01, W03, W05 and the
  heartbeat), in `tests/runtime/schedules-*.test.ts`. The helper cases above
  call `propose` and `handback` directly. These run a person's body through
  `executeCommand` and an agent's through `executeAgentCommand`, the functions
  the HTTP boundary mounts (the header of `schedules-harness.ts`). A third
  connection holds a row the racers need. Each racer starts only once the one
  before it is seen parked in `pg_locks`, and then the holder lets go. The order
  is observed, not slept through. W01 cuts the connection at `COMMIT` with an
  in-test TCP relay, `cutProxy`: once before the server receives the commit and
  once after it commits (`cutProxy`, `schedules-harness.ts`). `connect` defaults
  to a pool of one (`open`, `tenancy/database.ts`), so each racer needs a
  `Database` of its own. Two calls through one `Database` queue in the client and never
  meet in the server.
- Append-only is asserted twice. The application role is refused by privilege,
  and the owner, who does hold `update`, is refused by the trigger. Without the
  second half a later migration granting `update` would make the trail amendable
  without anyone noticing.

## The work controls

The ledger's support controls reach this package through declared operations
([API.md, "The support controls"](API.md#the-support-controls)), never through
direct SQL.

- **Cancellation** is `cancelAndClassify` (`recovery.ts`), reached by
  `task.cancel`. In one transaction under the complete ordered lock set, it
  makes the lineage terminal, releases each live lease on the lineage, revokes
  the delegation each lease was issued under, ends `planned` and `claimed` runs
  as `cancelled`, and classifies the lineage's own holds. It discovers every
  `planned` or `claimed` run on the lineage and locks each with the rest of the
  set, run before lineage, so it serialises with `task.decide`, which takes the
  same order, rather than deadlocking. A run added between discovery and the
  locks rolls the cancellation back for one retry (`cancelAndClassify`;
  `tests/runtime/decide-cancel-revoke-races.test.ts`). Cancellation reaches a trashed
  task's lineage, so a trashed task's approved hold can still be released, and
  `task.restart` and `task.propose` on a trashed task stay `NOT_FOUND`
  (`lineageOnTask`, `commands/tasks-controls.ts`; `proposeOnTask`,
  `commands/tasks-propose.ts`; `tests/commands/trash-purge-cancel-scope.test.ts`,
  `tests/runtime/propose-operands-and-authority.test.ts`).
  The delegation's recorded cause is `work_retired` (`retireWork`). A run already handed back
  keeps that state. The cancelled agent's next call answers
  `DELEGATION_NOT_LIVE`, and the same agent can pick up a restarted lineage
  (`tests/runtime/lifecycle-cancel.test.ts`). A handback that commits between
  discovery and the locks leaves a smaller set, and the cancellation goes on
  with it (`tests/runtime/lifecycle-cancel-race.test.ts`). A set that grew
  because a pickup committed its lease in between rolls back with nothing
  written and raises `AffectedSetChanged`. Recovery replay and authority loss
  raise it on any change to their set. The person command entry retries it once,
  in a fresh transaction that discovers again (`isRetryableViolation`,
  `register-store.ts`), so the first request answers with the applied cancel
  (`tests/runtime/cancel-rediscover.test.ts`). A second loss reaches the caller
  as a fault, with one `failed` audit event
  (`tests/runtime/retry-bounds.test.ts`). Startup recovery does not retry. A
  changed set there fails the start. `task.cancel` holds the canceller's
  covering grants for share before its runtime set, as decide and pickup do,
  and re-reads `write`, and for `task.cancel` `decide` (T3a), on the task at
  the locked instant before its first write (`holdCoveringGrants` and
  `checkAuthorityAt` in `cancelAndClassify`). A
  revocation that locks the grant first makes the cancel `SCOPE_NOT_GRANTED`
  with nothing written, and one that comes second waits for the cancel to
  commit (`tests/runtime/decide-cancel-lifecycle-under-lock.test.ts`).
- **Authority** for `task.cancel` and `task.restart` is `decide` on the task
  named in `recordId` (T3a), asked again with the grants held for share;
  cancel's runtime also asks `write` under its locks. A restart closes the
  task's open envelope, so the new lineage's approval opens its own and the
  old one keeps its settled spend. A record-scoped decider controls its own lineage
  (`authorisedOn: 'record'` in `COMMAND_SURFACE`, `core-wire/src/surface.ts`;
  `tests/commands/control-scope.test.ts`). `task.pickup`, `task.heartbeat` and
  `task.handback` are authorised as `write` on the task their reservation or
  lease belongs to (`authorisedOn: 'claim'`, the same file), the scope the
  runtime and `grant.revoke` ask under their locks. A record-scoped writer works
  their own lease on that task. An id that resolves to nothing is asked at
  business scope, so a foreign and a fabricated id get the same answer
  (`SCOPE_OF.claim`, `commands/prepare.ts`).
- **Identifiers.** A uuid is one identifier however it is cased; handlers
  compare the lower-case form. `task.cancel` and `task.restart` lower-case the
  task and lineage (`lineageOnTask`), `task.decide` the gate and version
  (`decide`, `decide.ts`), and `task.assign` the person it names
  (`commands/tasks-state.ts`), so an upper-case id of the right row is that row
  (`tests/runtime/decide-cancel-lifecycle-under-lock.test.ts`). `task.rank` lower-cases
  `afterId` and `beforeId` (`rankTask`, `commands/tasks-place.ts`).
- **Authority loss** is classified by the revocation that caused it.
  `grant.revoke` and `delegation.revoke` end in `classifyAuthorityLoss`
  (`recovery.ts`, called from `revokeGrantAsManager` and
  `revokeDelegationAsManager` in `commands/authority-controls.ts`). Work
  authority for a claim is `write` on the task collection, the action
  `task.pickup`, `task.heartbeat` and `task.handback` are declared under. Losing
  `read` or `comment` does not end a claim (`dependents`,
  `authority-controls.ts`). Under the ordered lock set:
  - An agent's attempt that lost its work authority has its delegation revoked,
    its live lease released and its holds classified `authority_revoked`, with
    the delegation as the recorded cause. The delegation's `revocation_cause` is
    `authority_lost`, written in the same transaction (`classifyAuthorityLoss`,
    migration 0023). The agent's next call on its still unexpired credential
    answers `DELEGATION_NARROWED`, and nothing is reactivated.
  - `grant.revoke` also ends a person's own lease. When the revoked grant, or
    one it issued, was the holder's `write` on the task collection, through
    their person or actor subject, and no other live `write` covers the task,
    the same transaction releases the lease and classifies its hold
    `authority_revoked`, with the grant id as the recorded cause (`personLeases`
    in `revokeGrantAsManager`). A revocation's applied write always names
    `lostLeases`, empty when no person's lease lost its authority
    (`RevocationWrite`, `recovery.ts`).
  - The recheck after the revocation asks `write` at record scope on the task
    (`stillAuthorised`). A holder whose business-wide `write` is revoked while a
    record-scoped `write` on the task remains keeps the lease, and can renew and
    hand it back. So does an attempt whose person still holds `write` through
    another grant.
  - Each run whose claim ended goes back to `planned`, not to a terminal state
    (`reopenRuns`, `recovery.ts`). The abandoned hold is never revived: a
    claimant with current authority gets a fresh hold and attempt
    ([Why the lease is fenced](#why-the-lease-is-fenced)).
  - Both revocations answer with `detail.classifiedHolds`: the ids of the
    reservations the revocation classified, and nothing else about them
    (`classifiedHolds`, `authority-controls.ts`).
  - A marked or observed attempt keeps its full hold: a legacy row as
    `quarantined`, a dispatched one as `liability_unknown` (T3b).

  `replayRecordedTransitions` also finds a revocation that committed without its
  classification (`discoverEligible`, `recovery.ts`). Its production caller is
  API startup ("Restart recovery at API startup" above); the classifier cases
  are in `tests/runtime/lifecycle-authority-loss.test.ts` (six cases).

- **Restart** is `restart` (`restart.ts`), reached by `task.restart`. It reads
  the terminal lineage's last version and step and calls `propose` with
  `restartsLineageId`. Under the old lineage's lock, `propose` refuses a
  lineage on another task (`LINEAGE_NOT_ON_TASK`), a live or completed one,
  and one already restarted (`TRANSITION_NOT_PERMITTED`, the twentieth runtime
  code, 409). It then writes `restarts_lineage_id`, the column 0010 declared
  for this. The new lineage has version 1, a pending gate and no hold. Nothing
  the old lineage held is reopened or reused (G05). Its `expiresInSeconds`
  takes the same seven-day maximum as `task.propose`
  ([Why a lapsed gate reads expired](#why-a-lapsed-gate-reads-expired-but-stays-pending)).
- **Heartbeat** is `heartbeat` (`heartbeat.ts`), reached by `task.heartbeat` on
  both prefixes. Under the lease and delegation locks, the caller must be the
  holder and send the task's newest fence, or it is `LEASE_NOT_OWNED`. An agent
  presents the lease's own delegation. A person renews their own delegation-free
  lease under their current `write` on the task (`checkAuthority` in
  `heartbeat`). A lease that is not live, is past its instant, or whose
  delegation is settled, revoked or expired is `LEASE_EXPIRED` and is not
  revived. Expiry, the delegation's liveness and the renewal are all judged on
  one `clock_timestamp()` read taken after the lease and delegation locks
  (`lockedInstant`, `core-runtime/src/clock.ts`), so a heartbeat that waited
  past the expiry is refused and revives nothing. One renewal reaches at most
  `MAXIMUM_RENEWAL_SECONDS` (3600) past that instant and never past
  `MAXIMUM_LEASE_LIFETIME_SECONDS` (8 hours) after the pickup's `acquired_at`.
  It never shortens a lease. The delegation's expiry is copied from the lease
  row. No timer grants authority. Nothing runs on its own, a lease that stops
  beating expires, and the next pickup fences it as before. Bounded unstarted
  recovery stays the owning operations' classifier (W04), reached by pickup,
  cancellation and restart replay. T3b adds the sweep, the reconciliation
  pass's lease-expiry phase (`recovery/sweep.ts`): the API runs it per
  configured business on an interval, fences a live lease past its deadline,
  releases an unmarked hold in full and holds a marked step as
  `liability_unknown` at its whole maximum, which no timer path leaves.
  T3d1 extends that one pass (`recovery/reconcile.ts`, `passDeployment` in
  `apps/api/recovery-entry.ts`): after the sweep, the recorded-transition
  replay runs on the same interval, then the register is asked, under the
  step lock, whether an unknown step's effect happened. Present: settled
  once at the book's price for the one effect. Absent: the old hold stays
  held for a person, marked `absence_proved_at` (0037), the old worker's
  delegation is revoked, and the step resumes on a new hold and attempt that
  dispatches through T2c1's recheck (dispatch marks the step again for it,
  once the prior attempt is fenced). No answer: nothing moves. Last, the pass
  stops a replacement still held for a step a person wrote off, as the
  write-off stops one (#2321, `recovery/written-off-replacements.ts`): one at
  nothing recorded before #2282 stopped none. The queue never offers it. Each
  phase is one transaction per business.
  Every business has its turn at a phase before any has the next. One whose
  key does not resolve, or whose phase fails, is logged by name and has no
  later phase in that pass; the failed phase rolls back whole, and the
  businesses after it go on (#841). Start-up recovery still stops at the
  first failure.
  T3e1 names drops (`recovery/drop.ts`, 0038). A drop is never a person's
  cancellation, and each keeps its cause on the attempt: `provider_unavailable`
  (the provider's fault) and `connection_lost` (the network's), which a worker
  reports by handing back `dropped` with `report.dropCause`. The worker calls
  its provider only once the step is marked, since a call may act and lose its
  answer, so such a drop keeps its whole hold unknown until a person records
  what happened: the register (`registerEffectLookup`) holds only the comment,
  so a missing one cannot prove a reached provider did nothing and the pass
  leaves it unanswered; a registered comment still proves it happened. A lost
  hand-back answer is sent again under its first identity, never the provider
  call. Before the call the worker records its provider start
  (`task.heartbeat` with `providerStarting: true`, `attempts.provider_started_at`,
  under the lease lock, only on its marked, dispatched attempt), so the start
  is durable before anything may act. And `worker_lost` (ours), which the
  pass's sweep (`sweepLostWorkers`) names when a lease runs out with nothing
  reported: with a provider start recorded the register cannot answer either,
  and a person records what happened; with none, the missing comment is
  still an answer and the work comes back by itself.
  A silent run is running until then. The drop appends `dropped` to the run's
  events and joins its outage's one report, marked back once its step is
  reserved again (on the drop, on the pass's absence proof or on a person's
  "nothing happened") (T3e2, `recovery/outage.ts`, 0039),
  never an alert per run: drops of one cause in one business join the open
  report while they arrive within `OUTAGE_WINDOW_SECONDS` (300) of the last,
  which names the cause, its fault, the window and each run with whether it
  came back; the next drop after the window closes it and opens another. At
  most one report is open per business and cause. An unmarked step ends `dropped`, its
  hold released as before, and is reserved again as a new attempt on the same
  run and step, through `reserve` and only on a live lineage whose approval is
  current (T3d1's `resume`), with `reactivated` appended: the next pickup
  continues the run's events rather than starting again. A marked step keeps
  its whole hold `liability_unknown` with the cause, and only the
  reconciliation pass's proof resumes it. A cancellation stays `abandoned`
  and its terminal lineage never comes back.
- **Open on the heartbeat.** The two bounds, 1 hour a beat and 8 hours in total,
  are lane constants (`MAXIMUM_RENEWAL_SECONDS` and
  `MAXIMUM_LEASE_LIFETIME_SECONDS`, `heartbeat.ts`), not an owner policy. They
  are lane L3-CONTROLS's choice and await root or owner confirmation. The 8-hour
  total is enforced in SQL as
  `greatest(expires_at, least(instant + renewal, acquired_at + 8 hours))`,
  where `instant` is the clock read after the locks (the renewal's `update` in
  `heartbeat`). So past it a beat keeps `expires_at` and never extends it.
  `tests/runtime/schedules-heartbeat.test.ts` reaches the boundary by moving
  the lease's `acquired_at` back on the database clock, then beats through
  `task.heartbeat`.
- **An expired lease moves money only (T3f).** `task.observe` from a lease that
  expired after its effect applied still settles the priced cost (T2d), and its
  answer, stored in the register, marks `lease: 'expired'` (a live one is
  `live`). Nothing else moves: the lease, run, task and delegation read back as
  they were. Renewal, a second dispatch and a hand-back on that lease are each
  refused `LEASE_EXPIRED` (`tests/runtime/t3f-expired-lease.test.ts`). A silent
  run, never renewed, keeps its live lease and its hold until the lease runs
  out; only then does the pass fence it and hold the step unknown
  (`t3f-lease-edges.test.ts`). Leases are per task: one live lease per task,
  the second claimant refused `LEASE_HELD` (`lease-held-reach.test.ts`).
  Per-step leases are deferred: no step in this head runs apart from its task.

## The delegation credential key

An agent's pickup returns its delegation credential once, and the delegation
keeps only its digest. So that a lost pickup response can be answered again, the
credential is derived rather than drawn. It is HMAC-SHA256 over
`["ops-astro/delegation-credential/v1", keyId, businessId, agentActorId, delegationId]`
under a dedicated delegation credential key
(`credentialEncoding`, `authority/credential-keys.ts:83-91`; minted in
`mintDelegation`, `authority/delegations.ts`).

- **Custody.** The key is never the gate-signing key or the Supabase JWT
  secret. It lives outside the database and outside tracked files:
  `DELEGATION_CREDENTIAL_KEY_ID` (the active id) and
  `DELEGATION_CREDENTIAL_KEYS` (`id:base64url` pairs, each at least 32 bytes),
  or the gitignored 0600 file `.local/delegation.env`
  (`credential-keys.ts:120-165`, `:177-211`). `scripts/local-seed.mjs` or the
  first use creates that file once, with a fresh random key id, and never
  rewrites it (`local-seed.mjs:797-808`). With neither setting present, the
  file is read, and created if absent (`configuredCredentialKeys`, `:220-230`).
  `DELEGATION_CREDENTIAL_KEY_FILE` names another file to use in its place
  (`KEY_FILE_VARIABLE`, `:53`). With `DELEGATION_CREDENTIAL_KEY_FILE` set in the
  environment, the API server does not read `.local/delegation.env` at all
  (`localEnvironment`, `apps/api/server.ts`;
  `tests/api/delegation-keyring-file.test.ts`).
  The database stores only `credential_hash` (SHA-256) and the nonsecret
  `credential_scheme` and `credential_key_id` (migration 0022).
- **Backup.** Back up the delegation key file with the database. A database
  restored without its matching keyring cannot replay a lost pickup response:
  those replays fail closed with `DEPENDENCY_NOT_LANDED`, and presented tokens
  still verify by digest. Every API process serving one database must hold the
  same keyring.
- **Rotation and retention.** Rotate by adding a new id to
  `DELEGATION_CREDENTIAL_KEYS` and moving `DELEGATION_CREDENTIAL_KEY_ID` to it.
  Keep every old id while any live delegation minted under it may still need a
  pickup replay; a heartbeat can extend that. Never replace the bytes under an
  existing id. Ordinary replay never rotates or revokes a credential.
- **A missing or malformed key.** A keyring that is malformed or half configured
  stops the API at boot with the reason, never the bytes (the `credentialKeys`
  check in `main`, `apps/api/server.ts`). An agent `task.pickup` without a
  usable keyring refuses `DEPENDENCY_NOT_LANDED` before claiming anything
  (`pickupReservation`, `commands/tasks-pickup.ts`). A replay whose delegation
  names a key this process does not hold answers `DEPENDENCY_NOT_LANDED`
  `['task.pickup', 'delegation credential key <id>']`. A derived token whose
  digest does not match answers `DEPENDENCY_NOT_LANDED`
  `['task.pickup', 'delegation credential integrity']`. Neither rewrites the
  receipt or mints a replacement (`replayPickup`,
  `commands/agent-replay.ts`).

**The pickup replay.** A lost pickup response is retried with the identical
operation id and body and no delegation credential. It returns the original
handles and the same credential only while the delegation is live, the
delegating person's grants still cover the purpose, and the receipt's lease,
reservation, attempt and approved version are still bound, live and current.
Otherwise it gives the current refusal (`DELEGATION_NOT_LIVE`,
`DELEGATION_NARROWED`, `LEASE_NOT_OWNED`, `LEASE_EXPIRED`,
`RESERVATION_NOT_CLAIMABLE`) and no receipt content (`replayPickup`,
`commands/agent-replay.ts`). The register keeps the handles with a null
credential (`storable`, `commands/agent-envelope.ts`).

**The legacy limit.** Delegations minted before migration 0022 are
`credential_scheme = 'legacy-random'`. Their random credentials cannot be
recovered from their SHA-256 digests. Tokens already delivered stay valid. A
lost response on a legacy pickup replays its handles with `credential: null` and
`CREDENTIAL_NOT_REPLAYED` (`replayPickup`). Recovery is `task.cancel`, or a new
pickup once the old lease has expired. No migration or code path relabels a
legacy row as derivable, and 0022's trigger forbids it.

## The model call's ledger

`0085_model_calls` (AW-01; numbered after main's 0084 at the batch 2 join) adds two tables,
both tenancy-scoped with row security forced, and the fair share's count
(`model_route_room`, with its role `ops_astro_broker`; [DATA.md](DATA.md)).

- `model_calls`: one row per priced model call or recorded refusal, bound to
  its run, step, lease, approved version, reservation and delegation.
- A conversation call (`0096_model_call_conversation`, AW-01's conversation
  seam): a person's call from their own conversation, through
  `callModelInConversation` (`core-custody/src/broker-conversation.ts`). The
  row names the conversation and none of the five task facts, no delegation,
  a local route and nothing held (`model_calls_one_scope`); the conversation's
  foreign key joins with its table at the batch 3 join. The broker refuses
  before writing anything: another business's conversation, another person's,
  or any delegation (`AUTHORITY_LOST`); a cloud route (`LOCAL_MODEL_REQUIRED`,
  AW-03 egress off). AW-03's exchange is its one caller (the person path,
  after a message is kept; API.md). AW-01's ceilings count it in flight. A
  priced answer is above a hold of nothing and is held as unknown liability
  (on the stand-in stack, whose replay provider prices every answer, so the
  exchange shows no answer there until a local provider prices at nothing); the sweep holds a
  call still started ten minutes on (five times custody's longest wait). Its
  state is `reserved`, `dispatched`, `settled`, `released`, `refused` or
  `liability_unknown`, and constraints tie each state to its amounts, facts
  and drop. A call holds its operation's priced maximum out of the run's
  reservation from `reserved` until it settles; a task call holds more than
  nothing unless refused, but the agent's turn on the owner's plan
  (`model.agent_turn` on a cloud subscription route,
  `20261019130000_plan_turn_holds_nothing`, #2091) holds and settles at
  nothing, the exception true only with every fact present. `accepted_at`, `started_at`,
  `completed_at` and `landed_at` are separate, and a call reaches no level
  past what its operation declares. The route, its reach, the credential kind
  and the account that carried it are recorded; a replay call records no
  account. The application group may select, insert and update.
- Carrier (`20261005100149_model_call_carrier`, catalogue #439, #943): the
  route's provider (`provider`) and custody credential (`credential_ref`) are
  written with the route at every send, and the account custody names for
  that credential (`describe`) before the send, not only at a priced settle.
  The reconciliation pass asks only through the route with the row's key,
  reach, kind, provider and credential, only while the operation still goes
  to that provider, and releases only when custody's lookup answers on the
  same credential kind and account. A row missing any of them (written
  before the migration, or a replay credential, which has no account)
  releases nothing: a person records its outcome. The account is the
  credential file's `account` label, and the pass trusts it: it must be the
  provider's own account or organisation id, never reused for another
  account's key. A destination's address is not recorded: never re-point a
  destination at another instance the same key reaches while calls on it are
  held unknown. Test: `reconcile-releases-nothing-without-its-carrier`.
- Usage (`0098_model_call_usage`, ORCH37): a settled call records the model
  the provider says answered (`model_id`, null when the answer named none)
  and the units its answer says it used (`input_units`, `output_units`, both
  or neither), written by the priced settle in the transaction that settles
  the money and by nothing else, so a released, refused or held call carries
  none. The adapter's answer schema reads the model id (`readModelId`); one
  out of shape makes the whole answer malformed, bounded as any hostile
  answer, and the database holds the same shape
  (`model_calls_model_id_shape`, `model_calls_units_whole`). Test:
  `aw-01-call-usage`.
- Caller (`0104_model_call_caller`, AW-11): the delegation the broker's caller
  presented (`caller_delegation_id`): the lease's own for its holder, a
  child's for a helper spending on its parent's lease; null for a call no
  delegation made. `delegation_id` stays the lease's, the one ledger. Written
  once by the reserve, read by the execution graph's helper steps. Test:
  `aw-11-child-graph`.
- Faults (`0110_provider_faults`, AW-10): a call held as `liability_unknown`
  says which drop it was (`drop_cause`: `provider_unavailable` for a 429 or
  5xx, `connection_lost` for a cut with no answer, `worker_lost` for our side
  lost mid-call; null for a failure that is no drop), whose fault from the
  evidence (`fault`, `undetermined` for a timeout), the provider's code or
  null (`provider_code`, `http_<status>`), when it went unknown
  (`unknown_since`) and how it is reconciled (`reconcile_mode`:
  `provider_lookup` when the operation declared its proof codes and its
  adapter a lookup, else `person`). The hold also marks the run's step as one
  that may have acted (`markStepActed`), so the hand-back, the sweep and the
  pass stop on it. A status the operation declared in `nothingHappened`
  (replay: `http_429`) releases the hold whole, and so does custody's own
  refusal before a send, a carried call's included when this side's offer,
  accept or send judgement refused it before the request was written to the
  M5 (`CUSTODY_NOT_ADMITTED`, the caller told the judgement's reason). A
  release for any other reason, an M5's refusal after it reported the write
  among them, proves nothing and is held unknown, the maximum kept (#1623
  R1). Test: `a-carried-task-call-the-m5-refuses-after-the-write-stays-held-unknown`.
- Outcomes (#1623 R1, `core-custody/src/broker-stop.ts`): the transaction that
  stops an attempt records its one `run_outcomes` row and retires its work.
  Settlement does it for an unknown hold (`LIABILITY_UNKNOWN`), a release for
  the declared `LOCAL_PLAN_LIMIT` or the plan's `SUBSCRIPTION_PLAN_ALLOWANCE`
  (`waiting_plan_allowance`), the plan's `SUBSCRIPTION_PLAN_UNAVAILABLE`
  (`plan_unavailable`) or `SUBSCRIPTION_SIGN_IN_NEEDED` (`cancelled`, its own
  code), or another
  declared code (`cancelled / PROVIDER_NOTHING_HAPPENED`), and a custody
  refusal (`cancelled`). For a provider drop a worker could report
  (`provider_unavailable`, `connection_lost`) it also records T3e1's drop in
  the same transaction, through the `drops` hook model.call gives the broker; the reserve and the start for each refusal they record;
  the budget stop, cancellation, supersession, authority loss and expiry in
  their own transactions; the worker through `run.end`; and a completed
  handback its `success`, refused for an attempt with an outcome already, an
  open call or a marked step its own observation has not settled, except a
  launched step dispatched and never observed, which records
  `LIABILITY_UNKNOWN` (`core-runtime/src/handback-success.ts`). A call still
  dispatched or held unknown at the stop makes the row
  `unknown_provider_outcome`, the stop's own code kept as `stop_cause` unless
  that code is itself unknown. The first writer wins; the row never changes. The reconciliation pass's
  provider phase (`reconcileProviderCalls`, `core-custody/src/broker-reconcile.ts`,
  run per business by `passDeployment` after the sweep) asks the provider, through
  custody and by the call's id (the operation id every call sends, a
  conversation call's and a planning reply's too), about each
  held call whose step is held unknown, and about each planning reply held
  unknown (AW-04: it has no step), at most 50 a pass, those asked longest
  ago first (a call never asked, then by `lookup_until`, which recording an
  answer moves to that moment, so fifty that prove nothing cannot starve a
  newer call), one at a time and
  each through the gate a model call takes (`atCeiling`: the operation's
  ceiling for the business, then the route's ceiling and the business's fair
  share). A lookup with no room is not sent and writes nothing; the next pass
  asks again. With room, the same transaction, under the gate's locks, takes
  the lookup's slot on the asked call (`lookup_until`, `20261004040000_lookup_slot`)
  before anything is sent. The route's ceiling, the fair share and the
  business's own ceiling for the operation all count an unexpired slot as a
  call in flight: the lookup uses the provider's capacity as a call does, so
  two passes, or a pass and a model call, cannot both take the last place. A
  call another pass holds a slot on waits too. The slot is given back when the
  lookup ends, with proof, without, or when custody throws; a worker lost
  while asking leaves it counting until the operation's timeout plus 60
  seconds (`SLOT_MARGIN_MS`; custody's deadline covers the whole lookup).
  Only an answer in the
  lookup's own shape with a declared code releases the call; the step then
  resumes through the register's answer (`withProviderCalls`). Anything else
  writes only `reconcile_note` ("could establish nothing: ..."); a provider
  that gives one lookup no answer is asked nothing more that pass. A person's
  outcome or write-off (`budget.record_outcome`, `budget.write_off`) resolves
  the step's held calls in its transaction, with `outcome` and
  `outcome_person_id`; no timer does. `readCallDrops` reads a task's held
  calls in its business. Tests: `tests/broker/aw-10-*`.
- Turns and the call limit (#1623 R3, `20261019115000_turn_provenance_and_call_limit`,
  `core-custody/src/broker-turn.ts`, `broker-turn-read.ts`, `broker-limit.ts`):
  each hold of a run attempt records its place among the attempt's calls
  (`call_ordinal`, counted under the run lock) and the attempt's limit, the one
  its first hold recorded (`AGENT_MODEL_CALL_LIMIT`, or the deployment's
  `callLimit`). The settlement of the limit-th call writes `call_limit /
CALL_LIMIT_REACHED` and retires the work, whatever the answer, which still
  comes back marked terminal; the reserve refuses a hold past it, a backstop.
  A turn's ordinal must be that place. Its parts are bound at the reserve,
  again at the start, and again at a subscription's handoff against the task
  held there (owner line 72): an answer by the digest its settlement kept
  (`answer_digest`, sha256 of the canonical JSON of `{v, text, toolCalls}`;
  the words are never stored), scoped to the business and the attempt. Tool
  calls nested 64 deep or more, or holding a non-finite number, have no digest: the call still settles priced,
  and short of the limit the attempt ends `cancelled / TURN_MALFORMED` (on
  the limit-th call it ends `call_limit` as any answer does), since a later turn could
  never bind that answer; a part of that depth is `PROVENANCE_UNBOUND`. The
  turn's class is its strictest source's, kept on the answer as
  `answer_source`, so an answer never becomes less strict on a later turn.
- The agent's runner (#1624 R7, `apps/worker/agent-runner.ts`): the worker's
  step runner for an accepted plan before its Launch. It reads the task, then
  runs `core-agent`'s loop, each turn a `model.call` and each tool the
  product's own command through the worker's one call port under the run's
  delegation: `task.read`, and `live_correction.request` as a person sends it.
  A turn answered with no words (a reply lost and replayed from the ledger,
  or a send that was not ok) ends the attempt `ANSWER_LOST`, never success
  (R1706-F1). A `run.end` with no answer keeps the work, and the next pass
  computes nothing: it tells the same stop again until `RUN_ENDED` or a refusal
  answers it, so the sweep does not start the step again untold.
  `QUOTA_EXCEEDED` and `AUTH_SESSION_EXPIRED` are given before the request is
  looked at and are no answer. The telling ends with the lease at the latest;
  where the sign-in stays expired, the worker exits after ten refused passes in
  a row, naming the setting to check. Untold by then, the stop is the sweep's
  `lease_lost`, and the step starts again as a lost worker's does. The correction is stored `locating`; the M5 pins its base revision (#1693)
  and a person decides it. The runner opens no connection of its own.
- `copy_registrations`: the copy register's registration half. A call's
  outbound prompt is registered before it is first materialised, and nothing
  is sent without it (`COPY_NOT_REGISTERED`). Append-only: a trigger refuses
  update and delete, and the application group may select and insert only.

An observation settles its hold by the same rule (#832): the reservation and
the envelope close at the attempt's priced cost plus what the hold's settled
calls cost, and the attempt records its own cost. A call on the hold sent and
never settled, or a total above the hold, keeps the whole hold as
`liability_unknown` for a person; `task.observe` refuses `BUDGET_UNAVAILABLE`
retaining it, in words that name which. Observe locks the envelope with the
step, lease and reservation, ahead of them in the contract's order, so it never
waits on the envelope while holding a lease a hand-back is parked on (#834;
`tests/runtime/observe-counts-the-holds-calls.test.ts`).

The broker (`core-custody/src/broker.ts`, with its steps in the
`broker-*.ts` files beside it) writes both, and the `model.call`
command ([API.md](API.md), "The model call") is its one product caller. The
lease-expiry sweep's half is `sweepModelCalls`: a started call on a dead lease
is held as `liability_unknown`, never released; an unsent one is released.
The lease sweep (`recovery/sweep.ts`) does the same for a lost worker's calls
under its own locks before it classifies the step (`holdLostCalls`,
`recovery/broker-effect.ts`), naming the drop `worker_lost`, ours. Neither the prompt nor the model's words are stored in either table.

A call on a task a client is on is refused before any route is chosen
(C60, `CLIENT_MODEL_USE_OFF`, recorded as its step). A client's model use is
off by default and cannot be switched on while no local model exists (owner
line 72); the setting is stored on the client record once there is one (C32).
The broker reads the task's client link, the spine's client slot, holding the
run's task `for share` ahead of the lease (class `task` before `lease`), so a
`task.set_party` in flight is waited on, never missed. The start reads it
again under the same locks, and a task that gained a client since the hold
releases the call unsent. Offered a subscription route, the refusal is
`SUBSCRIPTION_NOT_FOR_CLIENT_WORK` instead (owner line 72, #1619).
The owner's ChatGPT plan's route (`chatgpt_plan`, #1620 P4) carries a run
nobody attends, but only one the owner started: the task created, and the run's
version proposed and every approval of it given, by a person then holding the
owner role. The run's standing is what the database stamped on its version
and each approval as they were written (`proposed_by_owner`,
`decided_by_owner`, #1909), from the active owner membership read `for share`;
a later write to membership history changes nothing. Any other run, a
scheduled one included, is refused
`SUBSCRIPTION_NOT_OWNER_STARTED` before a route is chosen, and a typed message
in a conversation never reaches it.

Owner line 72 by source (#1619). Free text goes to a cloud route only when the
route is a subscription, the owner's own seat, and the broker found the text
the owner's own work: the task's creation applied by a person then holding
the owner role, no client key, no applied write by an agent, a worker, or a
person then holding no staff role (provenance is judged at each operation's
time from membership intervals, never today's role). A subscription
send is judged again at custody's handoff in a transaction held until custody
has the request (`broker-admission.ts`), so a client link or a client's write
landing after the start sends nothing or waits for the send.

A field reaches a cloud route only when the broker finds its source
business-internal (S3). The field is bound, `from: { recordId, key }`, to
what the agent may read: the run's own task and a field the spine marks
`shared`. The task is a business-internal source when one of the business's
people entered it through the app, the API or the command line (the spine's
`source`) and no agent or worker has written to it since (the register's
applied operations on it, less those that leave its data alone). A caller's
claim of `business_internal` counts as `outside`. The task is already held
`for share`, so an edit in flight is waited on; the start reads it again and
sends the values read there. Client persons and guests do not exist yet
(C32); when they do, their writes must disqualify a task too.

## Instruction files pinned by digest

`0086_bootstrap_pins` (AW-02; numbered after main's 0084 at the batch 2 join) adds three
tables, each tenancy-scoped with row security forced. A file's identity is its
digest and its size; the path is provenance only.

- `run_definition_pins`: the run's definition reference slot, one per run.
  `ref_kind` is `bootstrap_file` (path, digest, size, read time) or, from C33,
  `definition_version` (the version's id and digest), each shape checked by
  the server. The accept-time manifest (every file the run may read, sorted by
  path) and its digest sit beside the pin.
- `bootstrap_reads`: the read ledger. One row per instruction read, entry and
  non-entry, in read order (`sequence`), exactly one `is_entry` per run. A
  ledger row needs its run's pin.
- `bootstrap_bytes`: the audit copy, one per business and digest. The server
  checks the bytes against their own digest and size.

The application group may select and insert a pin and a ledger row, and never
update or delete one; it may insert an audit copy and never read, update or
delete it. The worker and broker roles hold nothing on any of them. The run
itself is never rewritten either: 0086 takes back the application's update on
`planned_runs` (granted whole by 0010) and grants it on `state` alone, so a
run keeps its version, task and lineage. Restricted calls pin the column grant
at the full schema and every prefix.

`task.read` carries each proposal version's run pin and ledger rows as stored
(MP-6-2, `core-commands/src/reads/proposals.ts`), in the business and on that
run; never the manifest or the audit copy.

The audit copy may hold client material, so it retains as the run records it
copies (skill-migration contract 4.4; #27 row 5, retained and never deleted):
the retention register (`core-records/src/tasks/trash.ts`) puts it, the pin
and the read ledger in the `runtime` class beside `runs`, and the purge answers
each of them exactly as it answers the runs.

`core-runtime/src/definitions.ts` holds the operations, all first used by
AW-04's plan accept, the only activation. `admitActivation` refuses anything
but a person's manual act before a run exists (`ACTIVATION_MODE_NOT_PERMITTED`
for a schedule, event, timer or the system; `DELEGATION_EXCLUDES_ACTIVATION`
for an agent). `captureManifest` takes the accept-time manifest,
`pinBootstrapFile` writes the pin from an admitted activation only, and
`readPinned` is the pinned read. It runs under the caller's live lease on the
run, which it takes `for update` (lock class `lease`, its only lock) and then
judges on the database clock, so a lease released or expired while the read
waited is refused and nothing is recorded. With no pin it resolves nothing by name or path (`DEFINITION_UNAVAILABLE`),
and bytes that are not the manifest's are `DEFINITION_DIGEST_MISMATCH`. It
writes its ledger row and its one audit event before it returns the bytes, so
a read that cannot be recorded fails the transaction and returns nothing. The
audit copy is kept in a savepoint (`TransactionQuery.savepoint`, the driver's
own nested scope): a copy the store refuses keeps the read, its ledger row and
its event, and raises the business's one `audit_copy_missing` row for that
digest on the outage report (`raiseMissingCopy`, 0106, AW-04 missing audit
copy); a later miss of the digest joins it. `setDigest` is the path-sorted set digest over a run's reads.

The accept itself is `acceptPlan` (`core-runtime/src/plan-accept.ts`, AW-04):
one person's approval of the plan's gate, in the caller's one transaction. It
admits the activation as that person's manual act, captures the manifest (the
entry file first, then every other file the run may read) before any row is
written, so an unreadable file or an odd path is `DEFINITION_UNAVAILABLE` and
nothing is decided. The store itself unreachable (the instruction root gone or
unreadable) is the same code naming `fault: ours`, telling the person that
nothing was approved and no run started (`storeUnavailable`, AW-04 pin
recovery); a restore that puts other bytes at a path is a new file, so runs
pinned before keep their digest and a read on one refuses
`DEFINITION_DIGEST_MISMATCH`. Then `decide` approves (its own `gate:decide` check, locks,
signed decision and reservation, and its refusal is the accept's); then the pin
goes on the gate's run with the manifest beside it. A pin that cannot be
written fails the transaction, so an approval never commits without its pin,
and a gate is approved once, so a second accept is refused and leaves one pin.
Last, the plan is bound to the decision in `plan_records` (`0102_plan_records`):
the exact words, the structured record (`core-runtime/src/plan-record.ts`,
checked for vocabulary, references, duplicates and cycles before anything is
written), the SHA-256 of each, the run and the caller's origin conversation.
The application may insert and read a bound plan, never change or remove one;
it retains with the run's records. The accept authorises no effect: the plan
decision is not an effect gate (AW-08's launch).

The command is `task.accept_plan` ([API.md](API.md#the-plan-accept)), at
parity on the API and the command line. It reads the files from the server's
instruction root (`core-runtime/src/instruction-root.ts`), one read-only
directory named by `OPS_ASTRO_INSTRUCTION_ROOT`; a symlink at any segment, a
name outside the root, a directory or a missing file reads as nothing, and no
root configured refuses the accept. A root that resolves to the filesystem
root is refused as an unavailable instruction store (`fault: ours`).
C33's `definition_version` replaces the
directory when it is built. Not here yet: the task and its components created
in the same transaction (the gate's task exists from the plan's proposal), and
the run's own origin column (the bound plan and the audit event carry the origin).

## The planning budget

Every planning reply before the accept is priced (U10), against a small budget
of its own (`0107_planning_envelopes`, `core-custody/src/broker-planning.ts`).
The business's planning cap is the `budget_caps` row keyed `planning`. Until a
person moves it the cap is AUD 50 (`PLANNING_CAP_DEFAULT`, the owner's ruling,
NATHAN-STAGE1-TODAY 4): the first hold in a business with no row writes the
default as its row, under the same lock. Each conversation spends through one
planning envelope, which names the conversation and its owner and carries no
totals.

- **The hold.** `callModelForPlanning` runs the conversation seam's checks (the
  owner in their own session, the catalogue, a local route under AW-03's rule),
  then takes the cap row `for update` and adds up every planning call under it:
  a settled call's actual, a held or sent call's hold. A reply whose priced
  maximum does not fit is refused `BUDGET_UNAVAILABLE` with nothing written;
  one that fits is written as its own row, sent, at its maximum on the envelope.
  Two replies at once meet on the cap's lock, so the second counts the first.
- **The end.** Priced within its hold, the reply settles at its price and the
  rest is released; positive proof nothing happened releases it; no answer, or
  a price above the hold, leaves it held at its maximum as unknown liability
  against the envelope until a person records an outcome, as a task call is.
- **The allowance line and the spend.** `readPlanningAllowance` answers whether
  a cap row holds it (no row is the default, all of it left), its limit, what
  is left of it across the business, and the
  person's own conversation's settled spend and held amount. The conversation
  part is filtered by its owner inside the query: another person's
  conversation, or a made-up one, or none, reads as nothing spent.
- **The drawer's allowance line.** `conversation.allowance` serves it
  ([API.md](API.md#a-persons-conversation-with-the-agent)) to the team holding
  `conversation:write`, since the cap and what is left are the business's; a
  member reads them as the owner does, the cap `settings.read` shows (owner
  ruling, 1 October 2026). A named conversation must be the caller's own, or
  it is `NOT_FOUND`. The drawer
  draws the line above the transcript from before the first message, and adds
  the tab's own spend and hold once its conversation has started
  (`apps/web/src/views/allowance-line.tsx`).
- **Setting the cap.** `budget.set_planning_cap` writes the `planning` row and
  no other ([API.md](API.md#budgetset_planning_cap-aw-04-u10)): `billing:decide`
  on the whole business, against the limit the caller last saw, under the same
  row lock the hold takes; with no row the limit seen is the default's.
  Lowering it below what is committed is allowed; the next reply that no
  longer fits is refused.
- **On the settings page.** `settings.read` carries `planningCap` (limit,
  currency, and `set` false while it is the default) for every settings reader;
  the page's AI chat budget field moves it through the command, opened only
  for a session holding `billing:decide` (`screens/settings/planning-cap.tsx`).

As a money action (`billing:decide`) the command asks C59's recent sign-in in
the envelope (`STEP_UP_REQUIRED` past 60 minutes while the business's money
step-up setting is on). Not here yet: the planning spend beside the plan.

## The budget wait

The approved ceiling is the stop (AW-05; `0087_budget_wait`, numbered after
main's 0084 at the batch 2 join). A model call whose priced maximum does not fit in what the
run's reservation has left is refused `BUDGET_UNAVAILABLE`, and in the same
transaction the run stops and asks (`stopAtBudget`,
`core-custody/src/broker-wait.ts`). The reserve holds the run's task, the run,
the lease, the delegation and the reservation in the contract's order, so two
calls on one run reaching the ceiling at once stop it once. Pickup's stop at a
spent hold (`stopAtSpentHold`) calls the same operation, so the run stops the
same way whichever path reached its budget (S2, #438).

- **The ask.** `budget_asks`, one row per stop: the run, the reservation, the
  lease that reached it, the decision that approved the plan, the ceiling (the
  reservation's hold), the spend to date (what the reservation has committed)
  and the currency. The rows are the persisted count. A run asks three times
  at most and the third is the consolidated decision (execution decisions
  15.2). A stop after it raises no fourth ask: the run ends (`cancelled`) and
  a person is told on the task (`awaiting_person`, `needs_approval`), whether
  a call reached the ceiling or a step's calls spent its whole hold, and the
  refusal says so. Restart recovery settles that ended run's hold at its
  calls' spend. The application may insert and read an ask, never update or
  delete one; worker and broker hold nothing on it.
- **Nothing spends.** The lease ends (`released`) and its delegation is
  retired (`work_retired`), so a later call on it is refused before any hold.
  A waiting run's reservation stays `held`: the approved ceiling is kept for
  the answer.
- **No machine path out.** `planned_runs.state` gains `waiting_budget`, entered
  from `claimed` only. The trigger `planned_runs_budget_wait_holds` refuses
  any change out of it (23514) except by a person's answer (below). Restart recovery (`discoverEligible`) does not
  classify a waiting run's hold on its ended lease or retired delegation:
  neither is a transition to classify, and the wait is not a clock. A
  cancelled, rejected or superseded lineage is still classified.
- **Not here yet.** The question in the conversation where the plan was
  approved, with its two buttons (AW-04's origin, SL12's drawer). The answers
  themselves are commands, `run.top_up` and `run.end_at_budget_stop`, on the
  API, the command line and the app's client
  ([API.md](API.md#the-answers-at-the-budget-stop)); `run.top_up` holds
  `billing:decide`, so C59's step-up asks it in the envelope.

## The answers at the budget stop

A waiting run leaves the wait only by a person's answer to its latest ask
(AW-05; `0088_budget_answers`, numbered after main's 0084 at the batch 2 join;
`core-runtime/src/budget-answer.ts`). The trigger lets it become `planned`
only when that ask has a `top_up` answer, and `cancelled` only when it has an
`end`. `budget_answers` (one per ask) and `budget_approvals` (one per person
per ask) are append-only: the application may insert and read, never update
or delete.

- **Found, then locked, then decided.** An answer finds its rows first and
  takes no authority from them. The grants are held `for share`, then the cap,
  envelope, task, run, lineage and reservation are locked in the contract's
  order and everything is read again: the run still waiting, its latest ask
  unanswered, the grant live at the locked instant. The four-eyes threshold
  is read `for share` under those locks, so a change in flight is waited on.
  Two answers at once meet on the run lock and the second is refused
  `TRANSITION_NOT_PERMITTED`. If the run stopped again between the find and
  the locks, the open ask's hold is no longer the one found. An answer naming
  the earlier ask is refused `TRANSITION_NOT_PERMITTED` with nothing written,
  and the commands always name the ask (`run-answers.ts`), so that is what a
  person meets. Only a runtime caller naming no ask follows the new one: its
  answer rolls back with `AffectedSetChanged`, which the command entry would
  retry once against the new ask's own hold, and a direct caller sees the
  throw. Every write is in one transaction: a failure at any step applies
  nothing.
- **The top-up** (`topUpAtBudgetStop`, `billing:decide` on the task, a
  person). An agent is refused `DELEGATION_EXCLUDES_DECISION`. The plan's
  lineage must be live (`LINEAGE_TERMINAL`), the currency the envelope's
  (`CAP_BINDING_MISMATCH`) and the amount within the business cap
  (`BUDGET_EXHAUSTED`): the cap is the hard ceiling and no answer raises it.
  A trashed task takes no top-up: whether the task is live is read again
  under the task lock, so a trash that commits before the lock is seen, and
  the answer is `NOT_FOUND` with nothing written. The ordinary top-up
  (`budget.ts`) reads it the same way. The plan approver approves where they
  still hold `billing:decide`, otherwise any holder (`SCOPE_NOT_GRANTED`
  names the approver). Where the plan approver's approval waits, it pairs
  first, ahead of an earlier one (`pairFor`'s `prefer`). Four eyes
  is the core's one rule (`four-eyes.ts`), the one T2e's top-up and T3c's
  write-off use: the band is `four_eyes_threshold` in the envelope currency's
  major unit, read `for share` under the locks, null is off and no stored row
  is the shipped 500; the settings install lock (`lockSettingsInstall`,
  advisory key `<business id>:business_settings`) is held shared first, so a
  first row cannot commit under a decision that read none. Both are held
  before the locked instant is read (`lockedInstant(tx, ['four_eyes_threshold'])`
  in the top-up, the write-off and the budget-stop answer), so a grant that
  ends while the decision waits on them no longer counts. Postgres floors the
  band exactly to whole minor units, so a band of 500.005 makes 500.01 need
  two people. Above it the first approval is recorded and applies
  nothing, the same person again is `FOUR_EYES_REQUIRED` naming the
  threshold, a different amount is `FIELD_VALUE_INVALID`, and a second,
  distinct holder approving the same amount completes it, but only while the
  first approver still holds `billing:decide` on the task at the locked
  instant; a lapsed first approval pairs with no one, and the second is then
  a first approval of its own (`budget-answer-eyes.ts`). Completing raises
  the envelope's maximum by the amount, moves the spend to date from held to
  actual, sets the reservation's hold to the raised ceiling less that spend,
  and sends the run back to `planned`. Pickup's replacement branch then fences
  the released lease, classifies the old hold and re-holds that amount on a
  fresh reservation, so the run spends the raised ceiling once and the cap
  counts the spend once. A stop raised because the step's calls spent its
  whole hold (`budget-stop.ts`) has no hold left to raise: completing it holds
  the amount on a fresh reservation for the step (`holdTopUp`). A step
  settled `completed` in any transaction but the ask's own had its outcome
  recorded after the stop, whether a person recorded `happened` or
  `happened_differently` or a worker's observation settled it
  (`settleAtObserved`). Its top-up is refused `TRANSITION_NOT_PERMITTED`
  with nothing written, saying a top-up cannot apply, and the end answers the
  stop (`recordedRefusal`). After `happened_differently` the work reopens
  and resume has already reserved its replacement, which the refusal leaves
  held and the end releases. A settle and ask made in one transaction would still top up, but no
  path raises that today. The answer records the stopped hold's state as the locks read it (`hold_state`:
  `held`, `actual` or `abandoned`; `20261007110600_budget_answer_hold_state`).
  The version room a replacement is sized by (`versionRoom`, `pickup.ts`)
  counts a hold topped up while `held` and closed later at its actual plus its
  calls, since the top-up moved the calls' spend and the close charges only
  what it adds. A hold settled at its calls before its top-up counts once, at
  the greater. The migration records every earlier top-up `held` (money fix
  b, #988): no earlier row says which state its hold was in, and a guess from
  another row's stamp, step or amount can read a held top-up as closed. A hold
  closed before such a top-up then counts its calls twice, so its replacement
  stops at its budget and asks rather than spending past the approved ceiling.
  No top-up is left without a state.
- **The end** (`endAtBudgetStop`, `gate:decide` on the task, a person). One
  call with no confirmation (U7). The hold becomes `abandoned` with the cause
  `budget_stop_ended`; the envelope releases the unspent part and keeps the
  spend to date as actual. The run becomes `cancelled`. The task is not
  written: it stays open for a person. A trashed task is reached too: its
  hold is still counted, and the end is how it is given back. A hold a
  lineage cancel already classified is not released again. The run's other
  holds on the envelope that never started (no lease, no call, every attempt
  still reserved), such as the replacement resume reserved after
  `happened_differently`, are abandoned with the same cause and given back
  whole (`releaseUnstarted`); a leased or dispatched one is left as it is. A
  hold with an attempt left `liability_unknown` is not ended: an observation
  or a failed report kept it whole at a priced cost above the hold, or the
  classifier or a lost worker left a call on it open. That cost is counted
  nowhere yet, so the end is refused `TRANSITION_NOT_PERMITTED` with nothing
  written, and the hold waits for a person's recorded outcome
  (`budget.record_outcome`).
- **The spend to date** is counted as the broker counts it: settled calls at
  their actual, calls still open at the maximum they hold.

## The diagnostic trace export

AW-13, `0089_trace_export`, `0090_trace_export_horizon` and `0103_trace_expiry`. A run's durable events leave as timings, counts
and codes, never a sentence, to a trace target an operator reads.

- `core-runtime/src/trace-span.ts`: the span is a typed allowlist
  (`traceSpan`): a derived trace id (32 hex) and span id (16 hex), the event
  kind from a closed list (the run event kinds, AW-11's `delegated` and
  `child_handed_back` from 0101 among them), the transform version, start and duration in whole
  milliseconds, the event's place in its task's order, and a drop's cause
  from a closed list. Any other field, or a value outside a list, throws
  `TraceRefused`, which names the field and never the value. `otlp` writes
  OTLP/HTTP JSON with those cells as the only attributes. Ids are
  HMAC-SHA256 under the installation's trace key over the business and the
  run or event, so a replay sends the same ids and nothing maps a trace back
  without the key.
- `core-runtime/src/trace-export.ts`: `exportOnce` reads up to 100 events after
  the business's cursor, registers each eligible run's copy (`diagnostic_trace`,
  `run:<id>`, retained as `trace`) before it is materialised, delivers through
  the `Deliver` port, then advances the cursor or records a gap. An event
  already older than the trace window (30 days, `TRACE_WINDOW_DAYS`) when it
  is read is passed by the cursor and never sent, and registers no copy:
  retention would owe it a delete at once, and a run retention confirmed has
  only such events, so a retention step back that re-reads them brings no
  trace back. The read and
  the advance are separate transactions and no transaction is open while the
  target is asked. Anything short of a 2xx JSON reply is a gap with a fixed
  code (`target_unreachable`, `target_redirect`, `target_timeout`,
  `target_oversized_reply`, `target_oversized_body` for a 413 (the target
  must take a body of 100 spans; below that, it holds the cursor),
  `target_malformed_reply`, `target_refused`, `target_forbidden`) and the
  cursor stays. The gap names the cursor the
  batch was read after, read once in the read's transaction, never the row as
  it is when the gap is written: another export may have moved it while this
  one waited on the target. No run reads either table and no run waits on the
  exporter. OTLP `partialSuccess` is different: a positive `rejectedSpans`
  records `target_partial_rejection`; a populated zero-count response records
  `target_partial_warning`. Both return a `gap` outcome, never full delivery.
  Only lowerCamelCase fields are recognised, per the
  [OTLP JSON contract](https://opentelemetry.io/docs/specs/otlp/#json-protobuf-encoding).
  Target error messages are never stored or returned. Every event in that
  body becomes terminal because the target identifies no rejected event ids.
  Its receipts commit before another body is sent, including the next half
  after a 413. Each actual send renews the lease and refreshes terminal receipts,
  including receipts a former holder committed after this export read its batch.
  An entirely terminal body sends nothing and counts no new attempted spans.
  The attempted count includes each event once even when a 413 splits its body.
  A later failure keeps the
  cursor before unsent events while the committed receipts prevent retries.
  The remote acknowledgement and receipt commit are separate: a crash between
  them can still repeat a body. A receipt committed after the final refresh
  cannot fence a transport call already about to start either. This is not
  exactly-once delivery.
- `trace_export_cursors`: one row per business, the last processed event by
  its writing transaction's id and its own, `(tx, id)` (`run_events.tx`,
  `xid8`, 0090). The read takes only events below its snapshot's horizon
  (`pg_snapshot_xmin`): every transaction below it has finished and any later
  write has a higher id, so an event that commits late never lands behind
  the cursor. A long transaction anywhere on the cluster holds the export
  back until it ends; it never loses an event. One export per business at a
  time (`trace-lease.ts`, #963): the read's transaction first takes a lease on
  the row (`lease_holder`, `lease_until`, 60 s), only when no export holds it
  or its lease has expired, read under the row lock by `clock_timestamp()`;
  another export meanwhile is `held` and sends nothing. The holder renews the
  lease before each body, on the row's version (`xmin`) it last wrote, and
  gives it up when it advances or records its gap; the advance lands only on
  that version. A takeover or a retention step back gives the row a new
  version, so the old holder sends nothing more and its advance changes
  nothing. A failing export can delay a healthy one's tick, never undo it. A
  gap whose body the target may still store (`target_timeout`,
  `target_unreachable`, `target_malformed_reply`, `target_oversized_reply`)
  keeps the lease to its end, even past a retention step meanwhile, so a late
  store lands before the next export sends; while the target times out, a
  business exports at most once a lease. The other codes are answers that
  say the target took nothing; terminal partial acknowledgements also release
  the lease, after their receipts commit. A target that stores a body and answers 5xx
  anyway is not held off, nor is a store later than the lease. The lease has no
  token the target checks: a holder stalled for most of a minute between its
  renewal and custody's send could still send after a takeover. Such a body,
  stored after a delete, restores only its own spans, and retention's
  read-back of every sent span (below) finds the rest gone. Its own spans
  may already be past the window; they go at the run's next due delete. A
  cursor row
  with no place yet (the lease creates it) owes no expiry ask.
  `trace_export_gaps`: append only (a trigger refuses update and delete).
  For `target_partial_rejection` and `target_partial_warning`, `from_tx` and
  `from_id` identify the terminal event itself and `events=1` counts that
  event, not a loss. A unique business/event index covers both codes. Other
  codes retain the cursor-before-batch meaning and batch event count.
  Receipted events remain pending cursor markers after an interrupted advance,
  but are never sent or registered again. Retention omits them from expected
  spans and recovery resends; another missing span of the same run still
  restores. Existing copies retain their whole-trace expiry policy.
  Both tables are under tenancy; the application group may select and
  insert, and update the cursor.
- The port is custody's egress (`apps/api/trace-exporter.ts`): a custody
  process of the exporter's own with the target as its one destination,
  redirects refused, replies bounded by time and bytes. The target's project
  key pair sits in custody's credential file as `user:secret` under
  `scheme: "basic"` and leaves as HTTP Basic (the pinned target's OpenTelemetry
  route refuses a Bearer key), so the target's origin is https unless it is
  this machine's loopback address; the trace key is read by the exporter from its
  own file. The destination (`traceDestination`) also names a fixed header,
  `x-langfuse-ingestion-version: 4` (the contract wants it on every request;
  the value is the vendor's documented one), and three routes beyond the
  export's POST: `DELETE /api/public/traces`, `GET /api/public/traces/*` and
  `GET /api/public/observations/*` (one id segment each; the target keeps an
  OpenTelemetry span as an observation of the span's id). Custody (`core-custody/src/egress-routes.ts`) adds the
  header itself and answers any other method or path with `bad_path`; a
  request naming a header, or any key beyond its six, is refused whole; a
  header that is reserved (the credential, framing, host), not lower case, or
  not visible ASCII is refused when custody loads its list. `TRACE_EXPORT=on` is the one change that starts it
  ([API.md](API.md#the-composition-root)); the server then exports every
  recovered business on an interval, and a failure is logged by kind only.
- The pinned local target, `scripts/local/trace-target/`, proved by
  `AW-13 pinned profile`: the vendor's compose file at v4.33.0, byte-identical (its
  environment example is not stored: nothing runs it), a checked override (images from Docker Hub by digest,
  telemetry, media upload and batch export off, no SSRF allowlist, AI or
  cloud variable, signup closed, only the web port and only on loopback, every
  secret required from the run), and the model they render to, which is what
  runs. `node scripts/local/trace-target.ts check | up <port> | down` checks the
  pin and a fresh render, starts it with generated secrets in
  `.local/trace-target.env` without pulling, and destroys it with its volumes.
  The blob store's start command sets the raw event bucket's lifecycle rule,
  14 days on the prefix the worker writes, chained so the store stops if it
  cannot be set: on the OpenTelemetry path nothing else ever deletes a raw
  event. The pin check refuses a profile without exactly that rule. It reads
  each `${NAME:-default}` as its default, so Compose is run with no inherited
  name the model reads: a raw event prefix from the shell cannot move uploads
  outside the rule.
- Retention (`core-runtime/src/trace-retention.ts`, `expireOnce`): the
  product is the trace store's deletion authority. A pass for one business
  takes the runs with a registered trace copy, every event behind the
  export's cursor (a pending event would be exported after its trace went),
  the newest event older than the window (30 days) and an event after the
  place of their last confirmation, if any; writes an ask per run
  (`trace_expiry_asks`, append only, under tenancy; select and insert) with
  the export's cursor that check read, the run's place, in the same
  transaction; deletes their derived ids through custody, at most 1,000 per
  call; then reads each id back, because the endpoint may answer success for
  work it skipped: only a 404 confirms a run. Each page is one
  `trace_expiry_batches` row (append only, under tenancy; the application
  group may select and insert): the window, the runs asked, the runs
  confirmed at their place, and the gap code when it did not finish (a
  delivery code, or `expiry_unconfirmed`). A failed delete confirms nothing;
  an unconfirmed run is due again next pass. The store applies a delete
  whenever it likes, even after a timeout or after the pass failed, so an
  ask is owed until a batch confirms its run at its place or later, and
  while the run has a nonterminal event after that place inside the window: a
  confirmation proves one delete landed, never that no other is still
  queued. Each pass reads back every owed ask it did not just make, page
  after page; a run the export has sent nonterminal events of since its place (ones
  the window still holds) is read by each such event's span, newest first,
  until one is not there. A delete that landed between two bodies of a
  resend, or before a stale body landed (one a stalled export sent after a
  takeover, or one the target stored after a timeout and the hold), leaves
  some span missing, and the trace only grows until the run is sent again,
  so the run counts as gone. Each owed run costs one read per such event
  each pass. A span the store does not answer does not end the run's read:
  an older one may answer absent. Three reads in a row the store does not
  answer end the pass. A pass that leaves a run unanswered records the runs
  it read on a batch row (code `expiry_unconfirmed`, nothing confirmed;
  rows older than the window are not read again): those answered
  (`read_run_ids`), and those not (`unanswered_run_ids`), each with the span
  where its read stopped (`resume_ids`: the first unanswered span after the
  last one the store answered, or, when it answered none, the span after the
  one the read began at). A run read after the pass's other reads with
  nothing answered (the store's allowance may be spent) is left off the row:
  it keeps its turn and where it stopped. The next pass reads the runs it
  read longest ago first, never-read ones before all, and of one pass's,
  those it left unanswered first, each from where its read stopped and round
  to it. So each read moves on and, while the owed reads are the pass's
  only reads, passes no span the store would have answered; neither a few traces that never answer nor runs that always
  answer can spend every read a pass has before another run; and a run with
  more spans than the store answers in a pass is read through across
  passes. A block of L spans the store never answers, where a read resumes,
  takes about L - 2 passes as head to cross, one span each, up to about
  twice that when other owed runs are read. Reads the pass made before its
  owed read-back (its own asks') can still spend the allowance unseen
  (#994). A run found gone has
  its nonterminal events after its place sent again, in the transaction that confirms
  it, and a run that has such events is held back with its ask still owed
  (`expiry_unconfirmed`): the cursor steps back to just before the earliest such event (or
  stays, if already behind it) under its row lock, the lock the export's
  advance takes, and its version changes, so an export that read before
  the step never advances. While a run's ask is owed, an export that sends
  one of its events sends all nonterminal events since the place inside the window,
  earliest first, in bodies of at most 100 owed events with the export's own
  (up to 100 more) in the last, a body over 100 that the target refuses as
  too large (413) going again as two halves in order, so a delete landing between two exports leaves the trace whole
  and one landing between two bodies takes spans the read looks for. A
  confirmation covers only
  the events up to its place: a run with a later event, even one committed
  after the pass, is due again once that event is past the window. Two
  passes at once are harmless: deletion by derived id is idempotent, and a
  step back re-sends only events after a gone run's place, never the old
  events of a run the other pass just confirmed (the export passes events
  older than the window without sending them). The server runs it hourly beside the export.
- Readers: `trace.read` serves a task's runs' spans from `run_events`
  (`readTaskTrace`), held to the same allowlist without the ids
  (`traceCells`), behind `operations:read` and the task's own read
  ([AUTHORITY.md](AUTHORITY.md#trace-readers-aw-13)). The trace target's own
  logins (the owner, and the second operator after the timed restore
  rehearsal) are the installation's, not the product's.

## The email hook

The provider's delivery and bounce events reach `POST /api/hooks/email`
(AW-07b, `apps/api/mail-hook.ts`). `main` mounts the route only when
`EMAIL_HOOK_SECRET` holds a secret in the provider's form (`whsec_` and its
base64 key); a malformed one stops the server, naming the setting and never
the value. There is no sign-in on the route: the signature is the authority,
checked over the raw bytes before the body is parsed
(`packages/core-connectors/src/email-hook.ts`), within five minutes either side
of now. A verified event moves only the attempt of the business that sent the
message (`landEmailEvent`, `core-custody/src/broker-email-hook.ts`):
`email.delivered` moves an accepted attempt to delivered, and `email.bounced`
moves an accepted or delivered one to failed, which is final in either arrival
order (a delivery is the receiving server's acceptance, and a bounce can follow
it); `sent`, `opened` and `clicked` move
nothing, and no hook path writes a decision. The hosted function
(`apps/api/function.ts`) does not mount the hook yet, as it does not wire the
model broker.

Enquiries from a form outside the app reach `POST /api/hooks/enquiries/<business>`
(#3342, `apps/api/enquiry-hook.ts`), which `main` and the hosted function both
mount, only with all three settings: `ENQUIRY_HOOK_SECRET` (`whsec_` and a base64
key of at least 24 bytes), `ENQUIRY_HOOK_BUSINESS` (the business's key) and
`ENQUIRY_HOOK_FORM` (the form's key). One alone, or a bad one, stops the start,
naming the setting and never its value. A form key starting with `embed-` is a bad
one: it belongs to a form made in the app (#4204). The secret belongs to that one business
and form: the address and the body name both, and another is refused. The
signature is Standard Webhooks', checked as above.

One transaction files the message (`enquiry-land.ts`): at a live client known by
the email address, else at the one live client whose contact has the phone number,
else by the business name, else at a new lead with its source and contact. A number
two clients share, too short, repeated or counted up, says nothing (#3343). A client that exists already is not changed. Each message is a row
of `enquiries`, never changed; the same `webhook-id` again answers 200 and writes
nothing. An answer is a code: 200 recorded; 400, 401, 403 or 413 for a message
that is malformed, unsigned or stale, for another form, or too large; 429 past 60
an hour for the business or 5 for one address; 503 for a fault, a business with no
worker, or a shut first-client gate. The sending site mails every enquiry whatever
the answer. To switch it off, take the settings out of the sending site first.

Forms made in the app are open to the websites they list (#4151): `GET
/api/forms/<business>/<form>` (`apps/api/open-forms.ts`) gives a published form with a pass,
mounted by `main` and the hosted function only with `OPEN_FORMS_KEY`, at least 32 random
bytes in base64. A bad key, or one that is also the key of `ENQUIRY_HOOK_SECRET`, stops the
start, naming the setting. No sign-in is asked and no cookie read or set. The browser is told
yes for the caller's own address when it stands on the form's list, and everything else is one
answer, 404 `FORM_NOT_FOUND`. A pass (`open-form-pass.ts`) is good for two hours, for that
business, form and version. Each copy of the app holds a form's text for a minute, so a closed
form is gone within one. Taking the setting away closes every form at once.

Two parts are Stage 1 only, held for Sol in `stage1/SOL-OWED.md`:

- **The sender check is a mock.** The sending subdomain's setup check (DKIM,
  SPF, the return-path MX) and the root's DMARC policy are read from the fake
  source (`email-sender-fake.ts`), and every report from it says `mock: true`.
  The send refuses `SENDER_NOT_VERIFIED` until the report verified. The real
  read needs a GET through custody, which is POST-only today; it is its own
  sensitive piece.
- **A replay of an event that moved nothing is refused from memory.** A
  replayed event id that moved an attempt is refused by the database, across
  processes. One that moved nothing (a `sent`, an `opened`, an event for an
  attempt already settled) is held only in the process that took it, for
  twice the timestamp window, so a second process could take it once more.
  It moves nothing either time, so local and staging accept it.

## An automation occurrence's run

AW-01 J, `core-commands/src/commands/occurrence-run.ts` and migration 0097
(ORCH36's ruling, option B). C33 records an occurrence, C52-A's dispatch
rechecks the activation and its standing approval under the activation's lock,
and then asks `startOccurrenceRun` for the run. It is never a command: no API
route, command-line verb or agent operation reaches it.

- **The task.** A new task in the definition's own business and client,
  landing `intake_state: accepted`: the standing approval is the decision that
  accepts it (automations contract 4.2). Its source is `system:automation`.
- **The run.** On that task, naming its occurrence, definition and approver,
  with no plan lineage or version: a plan version opens a per-run gate, which
  is what the standing approval stands in for. The agent's output on the task
  still takes its own review round (AW-09). One run per occurrence: the
  occurrence's advisory lock makes a second start answer the first as
  replayed, and past the code the database's unique index holds it.
- **Who writes it.** An active worker of the business, never a person or an
  agent (`WORKER_REQUIRED`). The worker's row is read `for share` under the
  occurrence lock and held to commit: a stop that arrives during the start
  waits for it to commit, a stop already committed refuses it, and a start
  that meets a stop still in flight waits for it, then is refused. The run
  row goes in through
  `ops_astro_occurrence`, taken for the one insert with
  `set_config('role', ..., true)`; 0097's trigger refuses an origin written by
  any other role, and any change to an origin after the insert, and
  20261012052116's refuses one whose occurrence is not approved or whose
  definition is not its activation's.
- **What refuses it.** An unknown or malformed occurrence
  (`OCCURRENCE_UNKNOWN`); a revoked, ended or superseded approval, or one that
  names no person of the business (`APPROVAL_NOT_STANDING`); a revoked version
  (`DEFINITION_REVOKED`); a malformed id, digest, size, client or title
  (`DEFINITION_UNAVAILABLE`). Each writes nothing. A newer release of the
  definition does not refuse it: the activation pins its version (automations
  contract 4.3).
- **What it writes.** The task, the run, its definition pin (0086, kind
  `definition_version`, pinned by the worker) and one `occurrence.run_start`
  audit event by the worker, whose payload digest covers the occurrence, run,
  task, definition, version, approval and approver.
- **Pickup.** Pickup claims reservations on approved plan versions, and 0097
  binds a reservation's run and version together, so no reservation can name
  an occurrence's run. AW-04 builds its claim.

The approval and version facts come through `ReadOccurrenceAuthority`, which
C52-A fills from its own rows under the activation lock (`readOccurrenceFacts`
in core-records `automations/dispatch.ts`); the worker hands dispatch
`occurrenceRunStarter(workerActorId)` (core-commands
`commands/automation-run.ts`). Before the start, dispatch takes C33's run
ceiling on the durable limit: at five runs in flight it answers `waiting` and
writes nothing. A start J refuses records no dispatch. A claim locks the
activation as dispatch does, and one transaction locks one activation
(`lockActivation`), so no writer upgrades a lock or takes a second activation
after the business-wide keys. Tests: `aw-01-occurrence-run`,
`aw-01-occurrence-run-isolation`, `c52a-run-start`, `c33-intake` and
`c52a-dispatch-claim-races`.

## Framework authority tests

The A1 to A8 suite and the four shared fakes stay in `tests/harness/`.
Tests: `aw-12-the-agent-holds-no-task-approval-or-retry-authority`,
`aw-12-authorities-broker`, `aw-12-authorities`, the A6 conformance suite
below, and `aw-12-fakes`.

The framework is the real one (#1905): the shipped agent runner
(`apps/worker/agent-runner.ts`, core-agent's loop on the pinned stack) in the
shipped worker, through the real agent door and broker to the replay
provider. One case per authority, each with a positive control, and each
shown red once against a broken boundary: the agent's working state reaches
the provider and no public or ops product row, and its next step is a person's decision on
the review gate the product holds (A1); its own resume of its handed-back
attempt, the same lease and credential computed again, sends the provider
nothing, has its stop refused and moves no gate, decision, lease, call or outcome until a person decides (A2);
its own turn with no reservation to cover it, after the hand-back or on an
invented lease, is refused with nothing sent (A3); a planted provider key in
custody's file reaches the provider and nothing the agent, the worker's
settings, the broker's configuration, the environment or the ledger holds
(A4); custody holds an answer naming an unoffered tool as malformed before
the agent sees it, recording `LIABILITY_UNKNOWN` with no tool run; an
unregistered model operation and a free-text verb are each refused with
their ledger or audit rows (A5); a failed turn is sent once, recorded
`liability_unknown`, never sent again by the agent or the worker, while only the product recovery pass
can schedule a reconciled replacement (A7); and the restricted worker role, the canary for a harness's role, is
refused 42501 on updating the run, its steps and its events, which the
application role reaches (A8). The test-only stand-in is gone (#509). The
in-process egress guard remains on every PR: the real runner, its correction
case and the shared fakes assert that no connection, DNS or fetch was attempted,
including a dependency's call home whose failure it swallows. Guard self-tests
retain captured-socket and overlapping-release controls.

A6, that the loop needs no egress, is proved under the kernel: `bash scripts/proofs/agent-egress-conformance.sh`
(`scripts/proofs/agent-egress-conformance.sh`, Linux, as root or through
sudo). It starts the supervisor's fixtures, a TCP listener and a DNS
responder on a controlled IPv4 and IPv6 address, in a network namespace of
their own, and runs the healthy control first: unconfined, as the dropped
uid, a captured socket, raw TCP on both families, a fresh resolver, fetch and
a child process each reach the fixtures and raise their counters. Then, under
`unshare --net` with loopback up and only the labelled broker double and
LangSmith recorder listening, `setpriv` drops uid, gid, groups, every
capability and privilege escalation before the confined suite
(`tests/harness/agent-loop-reaches-no-network.confined.ts`) imports the
pinned stack. core-agent's `runAttempt` ends a scripted `task.read` turn and a
final answer in success through its broker port. A passive transport observer
records attempts from before the agent stack is imported; only the labelled
broker's calls are allowed, so a swallowed call home fails even when the kernel
blocks it and no fixture receives it. The same ways out each
meet the kernel's refusal (`ENETUNREACH`, and `ECONNREFUSED` from the
resolver) with no counter risen. The suite refuses unless a root-owned,
read-only receipt names its namespace, an ancestor's pid, its dropped
identity, loopback-only routes, its listeners, its Node and its lockfile;
`agent-egress-suite-refuses-without-its-confinement` shows it failing with no
wrapper and under a forged receipt, and the wrapper refusing a missing
`unshare`, a `setpriv` that drops nothing and an `unshare` that makes no
namespace. `pnpm test` never collects the confined suite: a `.confined.ts`
file is outside the default include, and it runs under its own config.
The kernel command currently runs explicitly on Linux. Automated Linux CI
coverage is tracked in #3102.

## The agent's output takes its own review round

AW-09 (`review-round.ts`). Whatever the agent hands back with a successor is
the reviewed output (AW-08), and it takes the same revision loop as any
version (T3a): its own pending gate, two rounds of requested changes, then
approve, reject or escalate, a reject terminal and a restart a new lineage on
its own envelope. The agent's revision after requested changes is its output
too: `propose` marks it under the lease the revised output names
(`markRevision`), so approving it is the launch; a person's own revision on
that lineage is not marked, and its approval stays a plan accept. This holds
when the task came from an approved automation: the standing approval accepts
the task, never the output.

A person completes the round, never the agent that produced it. The surfaces
keep the agent out (its delegation never reaches `decide`, and the person
prefix resolves only a person's login), and `decide` asks again itself,
because its caller hands it the deciding actor and the schema checks only
that the actor exists. On every decision, whatever the version, the
decider's actor must be the active person actor of the person deciding;
anything else is `DELEGATION_EXCLUDES_DECISION`, under the locks and before
anything is written, for every decision, the escalate and the plan accept
alike.

An approval does not survive its version. When the agent's revision
supersedes an approved version, the proposal ends that version's lease and
delegation, so the agent's dispatch under it is `DELEGATION_NOT_LIVE` and marks
nothing; with the lease somehow live, dispatch's locked recheck of the
version answers `PROPOSAL_SUPERSEDED`.

A stuck agent (a failed handback) tells the task's assignee as well as the
person who authorised the run: one `waiting_run` item on the run, raised in
the handback's transaction (`raiseRunSettled`). It is a pointer and grants
nothing; the output it points at is still not the assignee's to decide (four
eyes). An assignee who authorised the run is recorded once, as that person.

"Reject this proposal" sits on the proposal's header, outside the gate card,
on the task page's lineage and on the Agent pane alike. The pane tells the
head version's story from its own hold (`headHold`): the settled hold of the
run that handed the output back is history, so the output's pending gate is
drawn armed, with approve, request changes and the header's reject on offer.

`isReviewedOutput` is AW-08's (`reviewed-output.ts`): a version is a reviewed
output when the handback, or `propose` for the agent's revision, marked it.
Tests:
`aw-09-reviewed-on-every-surface` (the invariant,
`agent_output_is_reviewed_on_every_surface`), `aw-09-no-self-review`,
`aw-09-isolation`, `aw-09-round-rules`, `aw-09-revision-launch`,
`aw-09-stuck-notice` and `aw-09-reject-header`.

## The launch is the effect gate

AW-08 part (b), `core-runtime/src/launch-gate.ts`, `receipt-link.ts` and
migration 0109. The plan accept lets the agent work and releases nothing; the
launch of the reviewed output is the only decision an effect waits on.

- **The facts at dispatch.** `dispatch` rechecks, under its locks and in this
  order (`EFFECT_TIME_FACTS`): authority (`AUTHORITY_LOST`), a superseded
  version (`PROPOSAL_SUPERSEDED`, its approval reset), a rejected or cancelled
  lineage (`LINEAGE_TERMINAL`), the approval itself (`DECISION_STALE`), the
  launch (`LAUNCH_NOT_DECIDED`: the approval behind the lease accepted a plan,
  not a reviewed output), the client's sign-off (`CLIENT_SIGNOFF_REQUIRED`
  409), the lease, the budget and the step itself (`TRANSITION_NOT_PERMITTED`:
  an attempt of the step was written off or settled `completed`, other than
  by a person's `happened_differently`, after which the step goes on, so a
  replacement kept for its in-flight model call never runs it again, #2305),
  then the reconcile mode. Each refusal marks nothing.
- **The reviewed output.** Whether a version's approval is a launch is
  `isReviewedOutput`, part (a)'s handback mark (0108,
  [Only the launch releases an effect](#only-the-launch-releases-an-effect)).
  A plan is never marked, so its accept never meets the sign-off check below.
- **The client's sign-off.** Where the business's `client_sign_off_required`
  is on, agency approval alone never releases the effect: the launch of a
  reviewed output cannot decide (`decide` refuses `CLIENT_SIGNOFF_REQUIRED`
  and writes nothing), and the dispatch recheck refuses every lease of the
  business with the same code, whatever approved it. The setting's row is held
  `for share` before it is read, so a change in flight is waited for and then
  seen. A missing row locks nothing, so the business's settings install lock
  (`lockSettingsInstall`, advisory key `<business id>:business_settings`) is
  held shared first; the install takes it exclusive before adding rows, so a
  first row cannot commit between the check and the dispatch marker
  (catalogue #463). Dispatch and the decision hold both before they read the
  locked instant (`lockedInstant(tx, ['client_sign_off_required'])`), so a
  lease, delegation or grant that ends during that wait is judged ended. The client's own sign-off is MP-11-5's (phase 8); until the portal
  exists the work stays held, visibly, under that code.
- **The receipt link.** The worker reads the provider's answer
  (`readProviderAnswer`, `apps/worker/usage.ts`): a status outside 2xx (a
  redirect included), a body over 4,096 characters, or a body that is not a
  JSON object is a hostile answer, handed back as a `provider_unavailable`
  drop, so the whole hold stays unknown, nothing settles and nothing is
  observed. Otherwise its `link` rides on `task.observe`, and `observe` keeps
  it on the attempt (`attempts.receipt_link`, 0109) only when `receiptLinkOf`
  does: `https:`, exactly the step kind's declared host
  (`EFFECT_RECEIPT_HOSTS`), no user, password, port, query or fragment, at most
  512 characters, the parsed form byte for byte the text sent, and no run of
  43 base64url characters, a delegation credential's length, as sent or once
  its percent escapes decode (`CREDENTIAL_RUN`), and, for an agent's
  observation, not the letters and digits of any live credential the agent
  holds in order: its delegations, the child delegations they minted, and its
  logins, unexpired (each derived again from its row, `agentCredentials`; one
  that cannot be derived keeps no link), nor those letters reversed or the
  credential's bytes in hex. The check is best effort against re-spellings: an
  agent set on leaking a credential has other ways out, and its short-lived
  sign-in token is not among them. Anything else is stored as null, which a reader shows as "no link", never as a link.
  0109's check repeats the shape and allows a link only on an observed
  attempt; its trigger fixes the link once the attempt is observed, so a link
  resolved later is not a receipt. `task.receipt` names it as `link` beside
  the decision, version, effect and settlement, and carries no undo.

Tests: `aw-08-approval-gate`, `aw-08-client-sign-off`, `aw-08-isolation` and
`aw-08-receipt-provider` (`AW-08 receipt link`, `AW-08 hostile provider`,
`AW-08 canary`), `receipt-link-keeps-no-credential`,
`receipt-link-keeps-no-respelled-credential` and `receipt-link-credential-run`.

## What is not here

- **No machine write-off.** The worker (`apps/worker/`, T2b), effect
  activation (T2c1, T2c2), the top-up (T2e, `topUp` in `budget.ts`), AW-05's
  top-up at the budget stop (above), the sweep (T3b), the reconciliation pass
  with a person's recorded outcome (`budget.record_outcome`, T3d1) and a
  person's write-off (`budget.write_off`, `recovery/write-off.ts`, T3c) are
  built. An unknown liability the register cannot answer waits for a person's
  outcome or write-off; no timer, pass or worker reaches either.
- **No audit row from this package.** `audit_events` is written through L3's
  command envelope, which owns the actor and the operation identity. The first
  attempt to write one from `handback.ts` aborted the whole transaction on a
  column that does not exist, which is the right answer to a second writer
  reaching into another unit's trail. One exception sits below this package:
  a revoke clearing an agent from the tasks it held (Assign to AI) writes one
  applied `task.assign` event per task in records' `revokeDelegation`, as the
  agent's own actor when the runtime revokes (`authority_lost`,
  `work_retired`).
- **No HTTP surface of its own.** This package is reached only through L3's
  command surface: `task.propose`, `task.decide`, `task.pickup`,
  `task.handback`, `task.queue`, `task.cancel`, `task.restart`,
  `task.heartbeat`, `run.top_up` and `run.end_at_budget_stop` are routed there, and its codes are registered, with their
  statuses, in `core-records/src/register.ts`
  ([API.md](API.md#the-operations-l4s-runtime-made-possible)).
- **No operation-identity replay.** `propose` and `decide` take no
  `operationId`; replay is L3's envelope, which already owns that mechanism for
  every other command. The register is their repeat-request identity, so a
  proposal sent twice under one `operationId` replays the first answer rather
  than opening a second lineage.
- **No audit writer.** `core-runtime` writes no `audit_events` row.
  `envelope.ts` audits every success and every refusal around the runtime
  handlers, including the loser of a decision race (G03): a
  `GATE_ALREADY_DECIDED` refusal leaves the same row as any refused attempt.
- **A refusal rolls back, and never raises.** A returned runtime refusal must
  not commit what its handler touched on the way. `attemptWork`'s savepoint
  rolls it back, and the refusal travels out as a value. An exception would
  take the transaction and the audit row with it.
- **The caller names none of the server's facts.** The actor, the person, the
  subjects, the signing key, the cap and the authorising person are the
  server's. The payloads carry what a proposal is, never who makes it. The
  handlers are `tasks-propose.ts`, `tasks-decide.ts`, `tasks-pickup.ts`,
  `tasks-handback.ts` and `tasks-lease.ts` in `commands/`, imported directly.
- **Restart (W06) is tested outside this package, and not yet closed.** Every
  case here is a transaction boundary and a fresh connection to a server that
  never stopped.
  `pnpm verify:restart` restarts a declared, disposable Postgres and the API
  process and compares the lineage, gate, decision, reservation, lease,
  attempt, delegation, receipt and register identities with their states. It
  then drives replays, the handback, a gate that lapsed while nothing ran and a
  Request Changes round over HTTP against the new process, and cancels and
  restarts a lineage there through the declared `task.cancel` and
  `task.restart`. The browser leg (B6) carries a gate, lease and attempt across
  a restart on a lane stack; its run at the integrated candidate is pending.
  The coverage table and the open items are in `docs/local/PROOFS.md`.
- **No full cover for a decision on read.** On v1 and v2 rows the round,
  decision time, lineage, acting identity, id, sequence and previous link are
  covered at most by the unkeyed link. U1 does not see a newest decision removed
  together with its gate's outcome. The read's resolver knows one signing key
  ([A decision is verified before a read returns it](#a-decision-is-verified-before-a-read-returns-it)).
- **No replay outside API startup.** The owning operations classify their own
  transitions. `replayRecordedTransitions` runs in production only when an API
  process starts. Nothing polls, and a Postgres restart under a running API
  waits for the API's next start
  ([Restart recovery at API startup](#restart-recovery-at-api-startup)).
- **No settlement of actual expenditure.** `handback` refuses any non-null
  `actualMinor` (R6). This head dispatches nothing, so it observes nothing it
  could settle. The settlement path, with its own proofs, belongs to the later
  authorised, evidence-backed accounting work.
