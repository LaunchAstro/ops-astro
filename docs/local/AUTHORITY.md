<!-- SPDX-License-Identifier: AGPL-3.0-only -->

# Authority and the domain model, as lane L2 built them

What a caller is, what it may do, and where those two questions are answered.
The data side (migrations, slots, records, tasks) is [DATA.md](DATA.md), which
lane L1 owns this round. This file is the identity, authority and model half,
and it cross-references DATA.md rather than restating it.

Nothing here is a plan. Every mechanism below is implemented in the tree with a
test beside it, and [what is not here](#what-is-not-here) says what is not.
Implemented and tested is not accepted. No mechanism in this file has been
accepted on the integrated head, and the review of that head is still owed.

## The three credentials, which are three things

A person's login, an agent login and a delegation credential are distinct
(transaction contract, delegation). Collapsing any two is the failure the
identity model exists to prevent. It arrives one layer up from the failure
migration 0002 guards.

| Credential                  | Resolves through                 | To                                          | Confers                                                                      |
| --------------------------- | -------------------------------- | ------------------------------------------- | ---------------------------------------------------------------------------- |
| A person's                  | `identity/login-resolution.ts`   | `Session` (person, actor, role)             | membership, and nothing else; authority is `grants`                          |
| An agent's                  | `identity/agent-login.ts`        | `AgentSession` (actor, no person)           | nothing at all                                                               |
| A delegation                | `authority/delegations.ts`       | `Delegation`                                | nothing stored; an intersection computed per call                            |
| An agent credential (API-2) | `authority/agent-credentials.ts` | its row, a fresh agent actor and its issuer | the ticked keys, standing, until expiry or revocation; not served yet (S0-6) |

A login is in `person_logins` or in `actor_logins`, never both. Two triggers in
0008 hold that from either side, because a login in both would make the order in
which the resolver reads them the thing that decides who the caller is.

Identity history is deactivated or reversed, never deleted. Since migration 0028,
Nathan's approved backstop, the application role holds no `delete` on
`person_logins` or `person_merges`, which matches `actor_logins` (granted without
it in 0008). No code deletes either
(`migrations/0028_identity_history_no_delete.sql`;
`tests/runtime/storage-backstop-migrations.test.ts`).

`AgentSession` has no `personId` field. It is absent, not null. A field that
is sometimes a person is a field some later `??` fills in.

A delegation credential minted since migration 0022 is derived, not drawn: an
HMAC of the delegation's fixed identity under a dedicated delegation credential
key, which is never the gate-signing key or the Supabase JWT secret. The key
lives in the environment or in the gitignored `.local/delegation.env`, and the
database stores only the digest, the scheme and the key id. Custody, backup,
rotation and the pickup replay it makes possible are in
[RUNTIME.md, "The delegation credential key"](RUNTIME.md#the-delegation-credential-key).

## What the agent may do: the intersection, per call

`checkDelegatedAuthority(tx, delegation, request)` is the whole mechanism. It
stores no permission, caches nothing, and copies nothing at mint time. On every
call it asks `effectiveGrants` what the delegating person holds right now, and
the purpose only ever narrows that.

The order of its checks matters:

1. `DELEGATION_EXCLUDES_DECISION`, first, so a decision is never reported as
   something else (I07).
2. `DELEGATION_OUT_OF_PURPOSE`, before any grant is read, so an agent probing
   outside its purpose learns nothing about what its person holds. A call is
   outside it three ways: a collection the purpose does not reach, an action it
   does not carry, or a scope that is not exactly the one task it was minted
   for. The last is the one-task ceiling. R5 is "R1's delegated agent,
   purpose-scoped to one task", and R1's own grant is business-wide. Without
   the stored scope, a call on a sibling task reaches that same grant and passes
   exactly as a call on the picked-up task does. A business- or party-scoped
   request under a delegation is refused here too. A collection may also carry
   fewer actions than the delegation lists: `run` carries `write` only (MP-6-2,
   `CEILING` in `delegation-keys.ts`), so a delegation that reaches `run` answers
   any other action on it here, and a mint that asks `run` for no `write` is
   `DELEGATION_WIDENS` naming the ceiling. A key no agent may hold is outside
   every purpose (#2649): `decide`, `share` or `manage`, a money key, or a key
   the catalogue gives no agent, the rule an agent credential keeps
   (`agentMayHold`). `decide` keeps item 1's refusal. A mint asking any other
   such pair of its collections times actions, or a pair that is not
   key-shaped, is `DELEGATION_WIDENS` naming it, before a grant is read and
   whatever its person holds; `run` asked for `manage` or `share` alone names
   the pair and the ceiling. A child mint is a mint. A call on such a key is
   refused here, so a row minted before the rule reaches nothing on it.
3. `DELEGATION_ALREADY_LIVE`: the agent already holds a live delegation for
   this purpose. `delegations_one_live_per_purpose_idx` (`0008:195`) is unique
   on `(business_id, agent_actor_id, purpose)` where
   `revoked_at is null and settled_at is null`. The key is the purpose _word_,
   not the purpose scope. A second mint for a sibling task under the same
   purpose is the same duplicate, and another agent minting for the same work
   is not one. Expiry is not in the predicate, so a delegation nobody settled
   goes on holding the slot after it stops permitting anything.
   `mintDelegation` settles a spent row in the serving transaction rather than
   refusing on it, which is what makes RUNTIME.md's R5 recovery reachable. A
   mint that meets the agent's unsettled delegation for the same purpose locks
   that row, then judges its expiry on `clock_timestamp()`. An expired one is
   settled and replaced, so an agent can replace its own claim after waiting
   past the expiry. The refusal exists because the index alone delivered the
   decision as a 23505: a 500 in process, a 503 `SERVICE_UNAVAILABLE` from the
   deployment, and no audit row for the attempt, because the serving
   transaction had aborted.
4. `DELEGATION_NARROWED`: the purpose reaches the call and the person's live
   grants no longer cover it. This is I08, and it keeps its own name.
   Substituting `SCOPE_NOT_GRANTED` would say the agent was never authorised,
   when the authority it drew on was taken away.

Revoking the person's grant therefore refuses the agent's next call, and so
does the grant reaching its own expiry. A delegation's expiry is the
lease's, not clamped to the person's earliest grant expiry (`task.pickup`
mints it with the lease's `expiresAt`; `mintDelegation` stores it as given).
Between the two the agent is narrowed, not ended. There is no path that widens
it, because there is no stored permission to widen.

`delegations_never_decide` in 0008 is the same rule as a constraint: a
delegation carrying `decide` cannot be written at all. `authority/index.ts`
exports no decide path either, so I07 is held three times: by the schema, by
the check order, and by what the module does not offer. On an ordinary insert
the constraint Postgres reports is `delegations_actions_known`
(`0008:188`), because `decide` is not among the known delegation actions;
`delegations_never_decide` (`0008:186`) is the named second barrier behind it
(`tests/db/decision-never-delegated.test.ts` shows each). The migration stays
as it is.

## The interfaces L3 consumes

Import from `packages/core-records/src/authority/index.ts`. That file is
pinned, so a rearrangement behind it is not a change to what L3 imports.

```ts
// authority/delegations.ts
mintDelegation(tx, MintRequest): Promise<DelegationDecision<MintedDelegation>>
mintChildDelegation(tx, parent: Delegation, ChildMintRequest): Promise<DelegationDecision<MintedDelegation>>
resolveDelegation(tx, agentActorId: string, credential: string): Promise<DelegationDecision<Delegation>>
checkDelegatedAuthority(tx, delegation: Delegation, request: ScopeRequest): Promise<DelegationDecision<readonly string[]>>
revokeDelegation(tx, delegationId: string, cause?: RevocationCause): Promise<Date | null>
settleDelegation(tx, delegationId: string): Promise<void>
digestOf(credential: string): string

type DelegationRefusalCode =
  | 'DELEGATION_EXCLUDES_DECISION' | 'DELEGATION_OUT_OF_PURPOSE'
  | 'DELEGATION_NARROWED' | 'DELEGATION_NOT_LIVE' | 'DELEGATION_WIDENS'
  | 'DELEGATION_ALREADY_LIVE' | 'DELEGATION_EXPIRED' | 'DELEGATION_REVOKED'
type RevocationCause = 'authority_lost' | 'delegation_revoked' | 'work_retired' // absent: 'delegation_revoked'
type DelegationDecision<T> = { ok: true; value: T } | { ok: false; refusal: DelegationRefusal }

/** `record` only. Record- and actor-scoped *minting* stays deferred; this is the ceiling. */
interface PurposeScope { readonly kind: 'record'; readonly id: string }

interface MintRequest {
  readonly agentActorId: string
  readonly delegatePersonId: string
  readonly mintedByActorId: string        // the authorising person's acting identity
  readonly purpose: string
  readonly collections: readonly string[]
  readonly actions: readonly Action[]     // never `decide`
  readonly purposeScope: PurposeScope     // the picked-up task's record id, mandatory
  readonly expiresAt: Date                // the lease's; not clamped to the person's grants
}

// The resolved delegation exposes the same `purposeScope`, read back from
// `delegations.purpose_scope_kind` / `purpose_scope_id` (migration 0016).
interface Delegation { /* ...as before... */ readonly purposeScope: PurposeScope }
```

```ts
// identity/agent-login.ts
resolveAgentLogin(tx, presented: VerifiedSubject): Promise<AgentSession | AgentRefusal>
EXPIRED_FIXES                                   // the fixes the door sends with AUTH_SESSION_EXPIRED (apps/api/app.ts)
// The agent entry is executeAgentCommand (commands/agent-envelope.ts). It opens
// withBusiness and calls resolveAgentLogin itself; no session wrapper is exported.

// identity/authentication-attempts.ts
recordAuthenticationAttempt(tx, AuthenticationAttempt): Promise<void>
readAuthenticationAttempts(tx, presented: VerifiedSubject): Promise<readonly AttemptRow[]>
```

```ts
// tasks/comments.ts
COMMENT_TYPE_KEY = 'task_comment'; COMMENT_SPINE: readonly SpineField[]
writeComment(tx, commentTypeId: string, comment: NewComment): Promise<string>
readTaskComments(tx, commentTypeId: string, taskId: string): Promise<readonly StoredComment[]>
externalCommentProjection(comments, fields: readonly FieldDefinition[]): readonly Record<string, unknown>[]

// records/preset-plan.ts
planPresetSync(tx, planner: Planner, request: PresetSyncRequest): Promise<PresetPlanDecision<PresetPlan>>
type PresetPlanRefusalCode =
  | 'PRESET_FIELD_UNCLASSIFIED' | 'PRESET_TYPE_UNKNOWN'
  | 'PRESET_FIELD_UNPLACEABLE' | 'PRESET_FIELD_DUPLICATE' | 'SCOPE_NOT_GRANTED'

// `PresetSyncRequest` is unchanged. The authority it asks for is not: `manage`
// on the family named by `recordTypeKey`, not on a blanket `preset` collection.
// L3's `preset.plan` must keep passing the request's own `recordTypeKey`.

// records/business-settings.ts
installBusinessSettings(tx): Promise<void>
readBusinessSettings(tx): Promise<readonly BusinessSetting[]>
readBusinessSetting(tx, key: string): Promise<BusinessSetting | undefined>
writeBusinessSetting(tx, BusinessSettingWrite): Promise<BusinessSettingWritten | SettingRevisionStale | undefined>
isSettingRevisionStale(value: object): value is SettingRevisionStale

interface BusinessSetting { /* ...as before... */ readonly revision: number }   // starts at 1 (0020)
interface BusinessSettingWrite {
  readonly key: string
  readonly value: number | boolean | string | null
  readonly expectedRevision?: number      // absent: write anyway
  readonly owningOperation?: string       // the command's own name, never the caller's
  readonly actorId?: string | null
}
interface BusinessSettingWritten { readonly id; readonly key; readonly value; readonly revision: number }
interface SettingRevisionStale {
  readonly refused: true; readonly code: 'VERSION_STALE'
  readonly names: readonly string[]       // ['revision=<the one the row is at>']
  readonly fixes: readonly string[]
}
```

`installTaskSpine` now also returns `taskCommentTypeId`, which is what
`writeComment` and `readTaskComments` take.

### Refusal codes, as L3 registered them

These are not in `IdentityRefusalCode` or `RecordsRefusalCode`, on purpose.
`core-records/src/register.ts` derives its `RefusalCode` from those unions and the
register is L3's file. A model module reaching into the command surface to add a
code is the coupling the register exists to prevent. L3 has registered every one
of them, with the HTTP status in the register's own column (`statusOf`,
`core-records/src/register.ts`). The last column says whether a caller can meet the
code on this head, and where that is shown.

| Code                                                                         | Status | Reachable on this head                                                                                                                                                                                                                                                                                  |
| ---------------------------------------------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AUTH_NO_AGENT_IDENTITY`                                                     | 401    | yes                                                                                                                                                                                                                                                                                                     |
| `AUTH_SESSION_EXPIRED`                                                       | 401    | yes, on both prefixes; this is the re-login path                                                                                                                                                                                                                                                        |
| `QUOTA_EXCEEDED`                                                             | 429    | yes, on both prefixes, after login resolution (`identity/quota.ts`, API-3)                                                                                                                                                                                                                              |
| `AUTH_SECOND_FACTOR_REQUIRED`                                                | 401    | yes, on the person prefix, for a login with a verified second factor, in any business, below `aal2` (C59)                                                                                                                                                                                               |
| `STEP_UP_REQUIRED`                                                           | 403    | yes, on `budget.top_up`, `budget.record_outcome`, `budget.write_off`, `budget.set_planning_cap` and `run.top_up` (billing:decide), `settings.set_four_eyes_threshold` (spend:decide) and `settings.set_money_step_up` when switching it off, past 60 minutes; an absent setting reads as on (C59, S0-5) |
| `FRESH_SIGN_IN_REQUIRED`                                                     | 403    | yes, on `/account/factor/enrol` (C59)                                                                                                                                                                                                                                                                   |
| `FACTOR_ALREADY_ENROLLED`                                                    | 409    | yes, on `/account/factor/enrol` (C59)                                                                                                                                                                                                                                                                   |
| `FACTOR_NOT_ENROLLED`                                                        | 409    | yes, on `/account/factor/verify` and `/remove` (C59)                                                                                                                                                                                                                                                    |
| `FACTOR_RESET_REFUSED`                                                       | 409    | yes, on `access.reset_factor`: own person, a member holding more, not one login, or live elsewhere (C59)                                                                                                                                                                                                |
| `SECOND_FACTOR_INVALID`                                                      | 422    | yes, on `/account/factor/verify` and `/remove` (C59)                                                                                                                                                                                                                                                    |
| `SECOND_FACTOR_LOCKED`                                                       | 429    | yes, after five wrong codes in fifteen minutes (C59)                                                                                                                                                                                                                                                    |
| `AGENT_QUOTA_EXCEEDED`                                                       | 429    | yes, an agent credential past a limit a minute or at once (API-2)                                                                                                                                                                                                                                       |
| `PROVIDER_ANSWER_INVALID`                                                    | 502    | yes, on the three factor routes (C59)                                                                                                                                                                                                                                                                   |
| `DELEGATION_EXCLUDES_DECISION`                                               | 403    | yes                                                                                                                                                                                                                                                                                                     |
| `DELEGATION_EXCLUDES_INTAKE`                                                 | 403    | yes: an agent's `task.triage`, the intake operation (minimum contract 6.1)                                                                                                                                                                                                                              |
| `DELEGATION_EXCLUDES_OPERATION`                                              | 403    | yes; see below                                                                                                                                                                                                                                                                                          |
| `DELEGATION_OUT_OF_PURPOSE`                                                  | 403    | yes                                                                                                                                                                                                                                                                                                     |
| ↳ _also_ when `request.scope` is not exactly the delegation's `purposeScope` | 403    | yes                                                                                                                                                                                                                                                                                                     |
| `DELEGATION_NARROWED`                                                        | 403    | yes: `grant.revoke` on the delegating person's grant, or that grant's expiry, between pickup and the agent's next call                                                                                                                                                                                  |
| `DELEGATION_NOT_LIVE`                                                        | 401    | yes                                                                                                                                                                                                                                                                                                     |
| `DELEGATION_WIDENS`                                                          | 403    | yes: `grant.revoke` on the approving person's grant, or that grant's expiry, between approval and the agent's pickup                                                                                                                                                                                    |
| `DELEGATION_ALREADY_LIVE`                                                    | 409    | yes, at mint time; see below                                                                                                                                                                                                                                                                            |
| `DELEGATION_EXPIRED`                                                         | 403    | yes: a child's parent ran out (see [Sub-delegation](#sub-delegation-aw-11))                                                                                                                                                                                                                             |
| `DELEGATION_REVOKED`                                                         | 403    | yes: a child's parent was withdrawn or handed back                                                                                                                                                                                                                                                      |
| `PRESET_FIELD_UNCLASSIFIED`                                                  | 422    | yes, with the field keys                                                                                                                                                                                                                                                                                |
| `PRESET_TYPE_UNKNOWN`                                                        | 404    | yes                                                                                                                                                                                                                                                                                                     |
| `PRESET_FIELD_UNPLACEABLE`                                                   | 409    | yes                                                                                                                                                                                                                                                                                                     |
| `PRESET_FIELD_DUPLICATE`                                                     | 422    | yes                                                                                                                                                                                                                                                                                                     |

**`STEP_UP_REQUIRED`** for a client (no membership) names `sign_in`, fix "Sign
in again with your password, then retry.", since a client may hold no second
factor and any sign-in in the last 60 minutes will do; a team member's names
nothing and asks for the authenticator code (C59, Q1). To replace the
authenticator app, `/account/factor/remove` takes a code from the old one, and
`/account/factor/enrol` is refused `FACTOR_ALREADY_ENROLLED` until it has.

`DELEGATION_WIDENS` is off `UNPRODUCED_CODES` (`core-records/src/register.ts`). The
mint reads the approving person's live grants when the agent picks the work
up, not when the person approved it (`mintDelegation`,
`authority/delegations.ts`), so a grant revoked or expired in between leaves
the pickup asking for authority the person no longer holds
(`tests/commands/delegation-widens.test.ts`).

**`DELEGATION_EXCLUDES_OPERATION`** is not an L2 code. The agent envelope
(`commands/agent-envelope.ts`) raises it, not `checkDelegatedAuthority`. It
answers an operation an agent may not call whatever it holds, which is anything
outside `AGENT_SURFACE`, and `runAgentCommand` refuses that first.
`AGENT_SURFACE` is read off the surface rows' own `agent` field
(`COMMAND_SURFACE`), and every name in it has a row of `AGENT_OPERATIONS`
(`commands/agent-operations.ts`) with its own `serve`
(`tests/commands/agent-surface-derivation.test.ts`). It is 403 and not
`DELEGATION_NOT_LIVE` 401 because a live credential would not change the
answer. `tests/acceptance/role-case-matrix.test.ts` case (h) asserts it
over every declaration. It is off `UNPRODUCED_CODES` (`core-records/src/register.ts`).

It is also the answer to an agent call that presents no delegation credential,
which is an agent before any pickup (`authorise`). Such a call reaches
`task.queue` and `task.pickup` (`BEFORE_PICKUP`) and nothing else. While the
agent holds a live delegation, credential presented or not, its `task.queue`
shows only the work of that task's client (#169, `queue` in
`core-runtime/src/pickup.ts`): the queue never shows it another client's
reservation, purpose slug or held amount, and a repeated read is served again
rather than replayed. The narrowing is the queue's alone: `task.pickup` of a
reservation the agent already knows is not narrowed. A `task.pickup` sent under a
delegation credential answers to that delegation: judged last, once the
agent's judgement holds it `for share`, it and its parent must be live and it must
name the task the claim took, or the claim rolls back (`DELEGATION_NOT_LIVE`,
`DELEGATION_OUT_OF_PURPOSE`; `pickup-delegation.ts`). The worker sends every
pickup so. Each queue entry's `ownerProposed` says the owner proposed and
approved it, as a role and never the person, so the worker also works the
owner's own plan on its delegation's task (ROUTE1905). A helper delegation
(AW-11) narrows its helper's queue to the parent's client while it stands, so
a parent that names another agent as its helper narrows that agent's queue
while the child stands (at most until the child's expiry). `task.decide`
without a credential is `DELEGATION_EXCLUDES_DECISION`, so a decision is still
named as one. `session.capabilities` is in `AGENT_SURFACE` but not in
`BEFORE_PICKUP`, so before a pickup it is refused the same way. After a pickup
it answers that delegation's purpose only while the delegation and the
delegating person's current grants intersect on the purpose record (`read`);
otherwise it is `DELEGATION_NARROWED` (`authorise`). Its `grants` are that
intersection, computed on every call (`capabilitiesOf`): each collection and
action the purpose carries that the person's effective grants still cover on the
purpose record. A person who keeps `read` and whose `write` expires leaves an
agent told `read` and not `write`. A `grant.revoke` that leaves the person
without `write` on the task revokes the delegation itself for `authority_lost`
([Revocation](#revocation)), so the agent is told `DELEGATION_NARROWED` instead.
The pre-pickup pair is not a grant and is not reported. A credential that is
presented but not live stays `DELEGATION_NOT_LIVE`, or `DELEGATION_NARROWED`
when it was revoked for `authority_lost` (`resolveDelegation`).

Every serving row in `AGENT_OPERATIONS` returns `JudgedLast`: a success must
provide `lastCheck`. `workJudged` runs the handler inside a savepoint, holds
the delegation, actor, login and audit chain, then calls that check. The check
asks the row's lease, grants and delegation again at the current clock.
A refusal rolls back the handler's work. Pickup checks the authority it just
minted, and a launch take checks the authority it hands over. Docs also asks
the delegating person's business-scope key. Queue and capabilities refresh
their projections after the waits. A handback may settle its own delegation,
an observation may settle money after lease expiry, and a helper handback
checks its credential binding even when that credential has expired or been
revoked. These exceptions confer no new authority.

The same holds on replay. A bare agent replay of a handback, with no credential,
answers `DELEGATION_EXCLUDES_OPERATION` without receipt content, and a presented
credential that is not live stays `DELEGATION_NOT_LIVE` (`replaySettledHandback`,
reached through `releaseReplay` in `commands/agent-replay.ts`). A capabilities
replay is authorised as a fresh call and projected again for the credential
presented now (`serveAgain`, same file), so a replay under another
delegation never releases the first delegation's `purposeScope`. A pickup replay
is the one exception to "no credential, no call"
([RUNTIME.md, "The delegation credential key"](RUNTIME.md#the-delegation-credential-key)).

Reads served again on replay run their final authority check under the same
identity locks as a first call. After the audit-chain wait, their fresh answer
replaces the earlier projection: expired capabilities and tasks removed from
the queue are not released. The stored first receipt stays unchanged. A final
refusal rolls back the replay event and records only the refusal.

**An agent's comment on its own task** now succeeds (SPEC-ADJUDICATE (a)).
`task.comment` has an agent row (the `task.comment` row of
`AGENT_OPERATIONS`), and the matrix's case (i) asserts the saved comment
identity. The agent may write in the `internal` audience only
(`AGENT_AUDIENCES`). A `client` comment is `AUDIENCE_NOT_PERMITTED` 422, which
the same case asserts. An agent credential (API-2) runs the person handlers as
its agent and is held the same way: internal comments, the agent's update
fields and the assignee only (`updateTask`, `assignTask` and `commentOnTask`,
#420). Internal-only is Nathan's ruling (OWNER-CARD section 6),
and `tests/acceptance/comment-rulings.test.ts` holds it over HTTP.

**`DELEGATION_ALREADY_LIVE`** is produced by `mintDelegation`
(`authority/delegations.ts`, for a sequential second mint and for two first
mints racing) and reaches a caller as 409 through `task.pickup`.
`tests/identity/agent-delegation.test.ts:321,337` hold the mint's answer, and
`tests/api/task-runtime-routes.test.ts:317,336` hold the 409 over HTTP with its
audit row. It is off `UNPRODUCED_CODES`, and the register's comment says why
(`core-records/src/register.ts`). `tests/commands/runtime-codes.test.ts` asserts that
it stays off ("has come off the unproduced list"), that it is registered at 409
and caller-visible ("registers it, gives it 409"), and that it is not one of the
twenty runtime codes ("is not one of the runtime codes"). The runtime passes
it through from the authority layer, the same way `DELEGATION_NOT_LIVE` and
`DELEGATION_OUT_OF_PURPOSE` travel, and does not own its status.

## Sub-delegation (AW-11)

An agent holding a delegation may hand part of its work to a helper agent
through `mintChildDelegation`: `run:write` inside its own delegation, depth
one, the parent's person, authoriser and record, and an operation set that
is a strict subset of the parent's (every collection and action the
parent's, at least one of the two fewer). The mint re-reads the parent under
a share lock, so a revocation in flight either lands first and is named or
waits for the mint.

The database holds the same rules for the application role
(`delegations_child_within_parent`, 0100), and fixes a delegation's
operation set, purpose, scope, person, authoriser and parent at mint
(`delegations_set_is_fixed`); only `expires_at`, revocation and settlement
move. Token claims add nothing (the U6 fallback): every call a child makes
re-reads its parent in the serving transaction and asks it the same question
(`checkDelegatedAuthority`), so the parent's state bites at the child's next
call: handed back or withdrawn is `DELEGATION_REVOKED`, run out is
`DELEGATION_EXPIRED`, its person's authority lost is `DELEGATION_NARROWED`.
The child's own credential, once not live, stays `DELEGATION_NOT_LIVE`.

A child spends on its parent's work, never on a lease of its own: its
`model.call` names the parent's lease and fence, and the broker admits the
lease's holder under its delegation or a helper holding a live child of that
delegation (`holdsWork`, `core-custody/src/broker-facts.ts`), so the call is
held on the parent's reservation under the parent's locks and one ceiling
covers both. An exhausted envelope stops the child as it stops the parent
(`BUDGET_UNAVAILABLE` with the budget wait); a pickup by the helper mints no
second delegation; a parent that runs out ends the child's calls with
`DELEGATION_EXPIRED` and its settled calls stay on the ledger.

The hand-over and the merged result are `core-runtime/src/child-work.ts`.
`delegateChild` hands part of the work over on the parent's own lease, at its
own fence: the task, lease and parent delegation are locked, the heartbeat's
owner check (`recheckOwner`) binds the parent to that lease, the child is
minted as above and never past the lease's expiry, and a `delegated` run event
is written (`0101`). The helper's one answer carries the business, the
resource (task, run, lease, fence, reservation), the approved version and task
revision, its own `collection:action` set, the parent's envelope, its actor
scope and expiry, the run's pinned bootstrap file or `null`, and what it cannot
do. `handBackChild` takes the helper's own credential (agent and digest
together): completed work, or partial work naming a registered refusal, lands
on the parent's run as `child_handed_back` and settles the child; a revoked or
run-out child may still hand back, since a handback grants nothing, and the
parent's lease is untouched. `childResults` is the parent's view: working,
handed back with its outcome, or dropped with the fault named
(`DELEGATION_EXPIRED`, `DELEGATION_REVOKED`, `DELEGATION_NARROWED`); nothing
re-delegates on a guess.

Both are agent operations (`commands/agent-child.ts`; API.md, "The hand-over
and the handback"). `run.delegate_child` is a `record` row on the lease's
task: `authorise` resolves the parent from the caller's own credential and
asks `run:write` of it there, so a parent the body could name does not exist,
and the runtime then binds that delegation to the lease at its fence.
`run.child_handback` is the one `helper` row: no grant is asked, the
presented credential itself is the authority and `handBackChild` binds it to
the caller's login. Neither credential reaches the register: a hand-over's
replay re-authorises the parent, finds the child still live and its own, and
derives the child's credential again under its pinned key; a handback's
replay is released only to the same helper presenting the same credential.
A person is refused both `SCOPE_NOT_GRANTED`.

A person sees the helpers under the parent's run on `task.execution` (API.md,
the execution graph): each helper's standing by the same rule, and its steps,
the calls the broker records with the caller's own delegation beside the
lease's (`model_calls.caller_delegation_id`, `0104`). When the parent's lease
runs out, the child it was capped at runs out with it and its credential is
`DELEGATION_NOT_LIVE`; the sweep brings the work back, and a replacement parent
picks it up and hands a new helper the work. The old child is never resumed.

Not built yet: an unplanned helper step against AW-06's planned layer.

## The expired session

The HTTP door (`apps/api/app.ts`) answers a verified GoTrue token that has
expired before any envelope runs, on both prefixes: a typed
`AUTH_SESSION_EXPIRED` 401 whose fixes are `EXPIRED_FIXES`
(`identity/agent-login.ts`), which a client can turn into a re-login path. It is
never an empty result, a 500 or a silent failure. A
person has to be able to tell "sign in again" from "you may not see this" from
"the server is broken", and only the first is something they can fix. The
browser half (holding the draft, re-authenticating, resuming) is L5's.

## The external party (R4)

A person of the business with a login, an acting identity and no
membership is refused `AUTH_NO_MEMBERSHIP` 403 until somebody shares a record
with them. With a live share and no business grant, the same login resolves as
an external party, whose session `roleKey` is null (`resolveLogin` in
`identity/login-resolution.ts`). Minimum contract 8.1 R4: "that task's shared
fields and client-audience comments only".

- **The share is a record-scoped grant.** `shareRecord`
  (`authority/shares.ts`) issues a root `read` grant at
  `scope_kind = 'record'`, under the sharer's own live `share` grant. A member
  without one is `SCOPE_NOT_GRANTED`. `revokeShare` (same file) takes it back.
  `revokeShare` withdraws a share whether the record is live or in the trash;
  `shareRecord` shares live records only, and a trashed or unknown record is
  `NOT_FOUND` (`refuseShare`; `tests/authority/share-revoke-on-trashed-task.test.ts`).
  A purge revokes the shares on what it removes
  (`tests/commands/trash-restore-purge.test.ts`).
- **Standing is a live scoped `read` grant.** `STANDING` in
  `identity/login-resolution.ts` counts unrevoked, unexpired grants below
  business scope whose action is `read`, held by the person or their acting
  identity. Any live business grant disqualifies. A scoped `comment` or
  `write` row alone is no standing, and the login answers
  `AUTH_NO_MEMBERSHIP`.
  An access expiry between the envelope's last ask, `askedAtCommit` in
  `commands/prepare.ts` using `statement_timestamp()`, and `COMMIT` is not
  caught, and no check before commit can catch an expiry in that remaining interval.
- **The one write on business records is a client comment.** A session with
  no membership reaches no write except those in `EXTERNAL_WRITES`
  (core-wire `surface.ts`, checked in `commands/prepare.ts` before the
  authority check): `task.comment`, only in the `client` audience
  (`commentOnTask` in `commands/tasks-comment.ts`); and its own account's
  writes, `session.end`, `inbox.seen` on its own item, and `preference.save`
  and `preference.dismiss_tip` on its own preference rows (`preference:write`
  is every signed-in person's, ORCH50's ruling of 1 Oct 2026;
  `tests/api/preference-write-client-user.test.ts`).
  Any other write is `SCOPE_NOT_GRANTED` 403, whatever other grant rows exist.
  With a `comment` grant on the task, an internal comment is
  `AUDIENCE_NOT_PERMITTED` 422. Without one, a comment in either audience is
  `SCOPE_NOT_GRANTED`, so a read share alone writes nothing of the
  business's. `notifications.set_channel` shares the `preference:write` key
  but is not a `person_preferences` row, and stays refused to R4
  (`tests/commands/external-notification-discovery.test.ts`).
  `tests/authority/non-member-grants.test.ts` proves each case.
- **The client comment is the lead's ruling, not an owner decision.**
  Coordinator 25 ruled on 24 Sep 2026, reading contract 8.1 R4, that an
  external party holding an explicitly provisioned comment grant may write a
  client-audience comment and nothing else of the business's, and that a read
  share alone writes nothing of the business's. Nathan may overturn it with
  one line: drop `task.comment` from `EXTERNAL_WRITES`.
- **The read is an allowlist.** `task.read` answers `sharedTask`, built from
  the catalogue's `shared` fields and the client comments, never `task` with
  parts cut ([API.md, "Reads"](API.md#reads)). R4 sees the task's `title` and
  the state's label, plus client-audience comments (I09 ruling), on a business
  a reseed upgraded as well as a fresh one
  (`packages/core-records/src/tasks/install.ts`). A sibling record
  and the board are `NOT_FOUND`.
- **`session.capabilities`** shows the party its shares' pairs, plus
  `task:comment` when it holds a comment grant. A provisioned `write` or
  `assign` row is not shown, since the R4 gate refuses every write outside
  `EXTERNAL_WRITES` (`usableOutside`, `reads/capabilities.ts`). Proved over HTTP,
  with `person.list` refused and naming no member, by
  `tests/authority/party-capability-reads.test.ts`.
- **Proved** over HTTP by `tests/acceptance/external-party.test.ts`: the
  login refused until a share exists, the `sharedTask` read, a sibling task and
  the board `NOT_FOUND`, and every write refused. The matrix's case (g) holds
  the read and the two `NOT_FOUND` rows. Neither calls `session.capabilities`.
  `tests/acceptance/i10-inflight.test.ts` holds
  an admitted shared read open across a `grant.revoke`: the read finishes with
  its content and the next call is `AUTH_NO_MEMBERSHIP`.
- **The seed enrols one.** `scripts/local-seed.mjs` adds an entry with
  `role: 'external'` to `.local/synthetic-users.json` and creates its GoTrue
  user (`:684-710`, run at `:843-851`). It gets a login and an acting identity,
  and no membership and no business grant (`local-seed-roles.ts:151-154`,
  `local-seed.mjs:219-221`). The seed makes no task, so it shares one only when
  rerun with `LOCAL_SEED_SHARE_TASK` naming a task, through `shareRecord` under
  the admin's own `share` grant (`:712-741`, `:880-889`).
- **Standing checks raw liveness.** Resolution asks whether a share grant is
  revoked or expired, not the `EFFECTIVE` chain in `grants.ts`. `shareRecord`
  issues root grants only, so the two agree today; a derived share under a
  revoked parent would still resolve and then be refused per call.

## Every attempt at the door

`authentication_attempts` (0008) is I13's separate authentication-attempt
owner. The domain audit records what a command did. This table records who got
through and who did not, a different question with a different reader, and for
a refusal it is the only record there is. A refused attempt never becomes an
operation, so it has no audit event to hang off.

- Both login paths write it, inside the caller's own transaction, so a refusal
  and its record commit together.
- It stores the presented subject as a sha256 digest, never whole. A refused
  attempt carries a subject this business has no relationship with, and storing
  it raw would park an identifier in a tenant that never agreed to hold it.
- On success the verified subject is this business's own `login_id`, `actor_id`
  and `person_id`, which is what "the verified subject" means in product terms.
- The application role has `select, insert` and no `update` or `delete`, so
  the application cannot amend the trail.

The domain audit differs between the two entries in two places (root N2). An
agent attempt whose fault survives the one retry writes no `failed` audit
event. The fault rolls back and is returned. The person entry writes one.
Agent reads are registered under their `operationId`, and person reads are not.

## The model corrections

**`owning_operation` is `text[]`** (0009). It shipped as one text column holding
space-separated names, which is a list encoded in a string. A reader who forgets
to split sees one operation called `task.complete task.reopen task.start`, and
no such operation exists. The conversion used `string_to_array` on the separator
the old constraint enforced, so no row changed meaning.

`FieldDefinition` carries both: `owningOperations: readonly string[]` is the
model, and `owningOperation: string | null` is the derived joined spelling kept
so the command register and its tests read one source while they move across.
Both come from the same array and cannot disagree. New readers take the array.

**The protected set is still asserted by name** (D02) in
`tests/tasks/task-spine-unit.test.ts`, against `PROTECTED_TASK_FIELDS`, and the
comment type's classifications are asserted in `tests/tasks/comments.test.ts`.

**The free slots are indexed** (0009). `planSlotAssignment` rightly refuses an
unindexed slot, because a slot exists to hold a value that can be filtered.
0005 indexed only the sixteen the spine reserves, so every one of the twenty
free columns was unusable and `preset.plan`'s only possible answer
was `SLOT_INDEX_ABSENT`. All 38 slots are now indexed; 18 are still reserved,
and the two counts are now separate assertions rather than one.

## Comments

`tasks/comments.ts` installs `task_comment` as a record type beside `task`, so
the classification lives on the field definitions where every surface inherits
it and the conformance set reads it back (D01). Nothing on it is `generic`: a
comment is not a form.

`comment_type` and `audience` are two fields because they answer two questions.
A `system` comment can be addressed to a client, and a `client` comment written
in error can be re-addressed internally without rewriting what it is. Collapsing
them makes "who sees this" a property of "what this is", which is how a leak
arrives with the next kind of comment.

`externalCommentProjection` is an allowlist in both directions (I09). The
comments are the ones addressed to the client. An internal note is absent
from the body, not hidden in it. The fields are the ones the catalogue marks
`shared`, read from the definitions passed in rather than a list held in the
module, so classifying a field is the only way to expose it. The test takes
`body`'s classification away and watches the value leave with it.

Comments are stored and projected through the API. `task.read` carries them
in full for an internal reader and through `externalCommentProjection` for
every other role. See [API.md, "Reads"](API.md#reads).

Both entries lock the task for `task.comment` through `lockTask`
(`commands/prepare.ts`), which selects by tenant, task type and id
`for update`. `lockTask` holds a trashed row as well as a live one, because
trash and restore need it. `writeTaskComment` (`commands/tasks-comment.ts`),
which both entries call, answers a trashed task `NOT_FOUND` in the same bytes
as a missing one and writes nothing (Nathan's ruling, OWNER-CARD section 6;
`tests/acceptance/comment-rulings.test.ts`).

### Team conversations (C71-D)

A direct message is a `task_comment` record with the audience `direct`,
anchored by its `conversation` field to a `team_conversation` record instead of
a task. No other table holds its body (RA-12). `chat.send_direct` writes it
through the same comment writer as `task.comment` (`writeComment`) under
`chat:comment`, the catalogue key the agency's members hold, and a delegated
agent never: the surface row is `agent: never`. A person with no membership is
refused at the door, and a teammate who is not staff here (a client's person,
the sender, another business's person) is `NOT_FOUND`, so a client is never a
member. The audit event records that a message was sent and never what it says.

Within a conversation, its members only. Every conversation read
(`chat.conversations`, `chat.messages`) filters by the reader's own member row
inside the query (`core-records/src/team/conversations.ts`), so the owner and
administrators read only their own. A member reads nothing written before they
joined or after they left. The same query asks again that the reader is staff
holding `chat:comment`, so a revocation committed after the door serves nothing
written or renamed since. The read marker (`chat.mark_read`) is the reader's
own member row, self-scoped like `inbox.seen`, and not audited (CS-7.25). It and
`task.mark_read` and `inbox.mark_read` (#4055) close the caller's own mentions, and the
last two their assignments (#4070), they may read now, and nobody else's; an agent closes none. The
client projection refuses a `direct` comment, as it refuses an internal note.
`tests/api/c71-d-direct-messages.test.ts`, `tests/api/c71-d-isolation.test.ts` and
`tests/api/c71-c-chat-messages-after-revocation.test.ts` hold it.

### Open channels

Open channels reuse group membership and message access. `chat.channels` exposes only live
channel names, descriptions, member counts and the caller's joined state to staff with
`chat:comment` in the same business. Its query rechecks standing. It exposes no message or
member identifier. Clients and agents cannot discover or join channels.

`chat.join` adds only the session person, after the conversation lock and a fresh authority
check. A current member's join is unchanged. Rejoining after leaving replaces the prior
window, so earlier messages stay unreadable. `chat.rename_group` changes only the supplied
name or description under the existing creator/manager rule. Channel creation and rename
serialise normalised names per business; private group names do not participate.
`tests/api/chat-open-channels.test.ts` proves the boundaries and name races.

### Group conversations (C71-G)

A group conversation is a `team_conversation` record of kind `group`, with its
name and its creator, and a member row for each person in it; its messages are
`task_comment` records with the audience `group`. No new table or record type
(`core-records/src/team/groups.ts`).

- `chat.start_group` asks `chat:comment` at the door, as a direct message does.
  Its teammates must be staff here: a client's person, an agent's actor or
  another business's person is `NOT_FOUND`, so neither a client nor an agent is
  ever a member.
- `chat.send_group` asks `chat:comment`, then a current member row; to anyone
  else the group is `NOT_FOUND`. It writes through `writeMessage`, the path a
  direct message takes.
- `chat.rename_group` and `chat.change_members` are `chat:manage`: a group's
  creator, and the owner and administrators, who hold the key by install
  default. The envelope cannot know who started a conversation, so the row is
  `self` and the handler asks: the creator while a current member, then a live
  `chat:manage` grant through `checkAuthority`, in the group or not. A member
  who has neither is refused `SCOPE_NOT_GRANTED`; anyone else outside it gets
  `NOT_FOUND`. Managing never lets the caller read a message: an administrator
  not in a group renames it or changes who else is in it, never adds herself,
  and never reads, lists or counts its messages. Changing members needs the
  member list, so its answers (`FIELD_VALUE_INVALID` for adding a member,
  `NOT_FOUND` for removing a non-member) tell a manager who is in it; that is
  the grant's, by #649. Never an agent's.
- `chat.leave` is the caller's own member row only, self-scoped.

Every send, marker move, member change and leave takes the conversation's lock
first. A member change cuts its window on a millisecond boundary no message
shares (it reads the clock and waits that millisecond out before it commits):
a removed or departed member reads nothing written after, an added member
nothing written before, and a re-added member reads from the new join only.
`tests/api/c71-g-group-conversations.test.ts`,
`tests/api/c71-g-group-members.test.ts` and `tests/api/c71-g-isolation.test.ts`
hold it.

### Live delivery and mentions (C71, CS-7.42)

Membership is the filter here too. A tab follows `conversation:<id>` on its one live stream only
while it is staff holding `chat:comment` and a current member, asked at the join and again before
every delivery (`reads/live-chat.ts`), membership and `chat:comment` in one statement, so a
revocation committed mid-admission admits nothing, nor does a grant that lapses while the statement
waits (its expiry read on `clock_timestamp()`); the board stream says a conversation moved only to
its current members who may chat. A mention in a message is refused `MENTION_NOT_READABLE` unless
the person named is a current member who may chat (staff holding `chat:comment`, as `chat.messages`
asks), and its inbox item is held by such members alone: a member who leaves or is removed, loses
`chat:comment` or whose access ends is no longer shown it, counted for it, let stamp it seen or
emailed it (asked before the seen insert and again after it, the stamp undone if access has gone,
and in the statement that reads the address, so access ended first stamps or sends nothing), and an
operations viewer outside the conversation is never listed it as unattended. An agent key (API-2)
that does not tick `chat:comment` is shown and counted none, as `chat.messages` refuses it. A
mention is raised at its message's posted time, so a member who reads the message, a re-added one
included, is shown and counted its mention. The owner and administrators hold no way round any of
it. `tests/api/c71-live-conversations.test.ts`, `tests/api/c71-chat-mentions.test.ts`,
`tests/api/c71-c-agent-key-without-chat.test.ts` and
`tests/api/c71-c-chat-grant-expiry-during-admission.test.ts` hold it.

## preset.plan

`records/preset-plan.ts` validates the whole preset before emitting a single
action. That is what "before any application" has to mean: a planner that
applied the good half and refused the bad one leaves a business half-synced to a
preset nobody approved, and the next run cannot tell what it decided from what
it inherited. It writes nothing even on success; applying is a separate
authorised operation.

**The authority is the family's, not a blanket preset grant.** The accepted
clause is "existing collection-manager/manage authority bounded to the owned
record family", with "no new role power" beside it. So the planner resolves
`recordTypeKey` to its record type and checks `manage` on _that family_: the
collection the type's records belong to. There is no collection column on
`record_types` yet, so the record type's key is the family (`task` records are
the `task` collection); `familyOf` is the single place that learns otherwise
when the tree grows a real mapping. Checking a `preset` collection instead
refused the legitimate manager of the task family and admitted a blanket holder
to every installed type, which is the opposite of what the clause bounds. The
type is read before the check but `PRESET_TYPE_UNKNOWN` is returned after it, so
an unauthorised caller still learns nothing about what is installed.

**Duplicate new keys refuse.** `field_defs_key_idx` permits one key per business
and type, so two entries claiming one key cannot both be created. Uniqueness is
checked across the whole request before any action is built, and the refusal
names the keys: `PRESET_FIELD_DUPLICATE`, zero actions, no writes. An installed
field named once is still `no_change`; named twice it is still a duplicate
request. This is ordinary invalid input that a validated dry run rejects rather
than promising an apply that the index will refuse.

"Unclassified" is both halves: absent, and present but not one of the three
modes the model has. A preset shipping `write_mode: 'sometimes'` has not been
decided about either, and defaulting it to `generic` opens a field nobody
opened.

The database's own refusal is not the mechanism. `field_defs.write_mode` is
`not null` with no default, so an unclassified field is already impossible to
insert, but that refusal arrives mid-apply and as a constraint violation rather
than as an answer about the preset. D05 says so, and the test counts
`field_defs` before and after to prove the plan touched nothing.

## Business settings

`business_settings` (0009) is the table the completion item named and four
landed contracts read without having. `records/business-settings.ts` produces
the named rows:

| Key                        | Default             | Write mode  | Why                                                                     |
| -------------------------- | ------------------- | ----------- | ----------------------------------------------------------------------- |
| `four_eyes_threshold`      | `500`, `null` = off | `operation` | changes who must agree before money moves                               |
| `client_sign_off_required` | `false`             | `operation` | changes who must agree before work completes                            |
| `money_step_up_required`   | `true`              | `operation` | whether a money action needs a recent second-factor sign-in (C59)       |
| `retention_window_days`    | `30`                | `operation` | read by `task.purge` as its window; never below the conversation window |
| `conversation_window_days` | `30`                | `operation` | seven days or more, never past the retention window (C122-1)            |

The classification matters here, not the values. A setting that decides
whether a second approver is needed changes authority, the same category the
task spine protects. Installing is additive: a second install adds what a later
release named and resets nothing, because the alternative is an upgrade that
resets a business's retention window to the shipped default.

**`task.purge` reads `retention_window_days`** (`commands/tasks-trash.ts`,
through `readBusinessSetting`) inside the serving transaction, so the window is
always the caller's business's row. The request body no longer carries one: a
body naming `olderThanDays` is refused `COMMAND_BODY_INVALID`
([API.md](API.md)). The purge applies no default, floor or ceiling of its own,
and no accepted source names one for the work window (C122-1's seven-day floor
is the conversation window's). `conversation_window_days` and
`client_sign_off_required` still have no consumer among the first slice's
operations. `four_eyes_threshold` has two: above it, `budget.top_up` needs a
second approver, a different person holding `billing:decide` on the task
(T2e, `core-runtime/src/budget.ts`), and so does AW-05's top-up at the budget
stop, `run.top_up`, which reads it under its locks ([RUNTIME.md](RUNTIME.md)).

**Every setting has a revision** (0020), for the reason a record has one: two
administrators editing one row from two browser tabs both wrote, and the second
silently replaced a value chosen before the first existed. The column starts at
1, an upgraded row starts there too, and both readers hand it back as
`BusinessSetting.revision`.
[DATA.md](DATA.md#a-setting-is-checked-against-its-revision) has the column and
how a write moves it.

`writeBusinessSetting` (`records/business-settings.ts`) is the one writer. It
locks the row (`for update`), compares the `expectedRevision` the caller read, and
answers a mismatch with `SettingRevisionStale`: the code `VERSION_STALE`,
`names` of `revision=<the one the row is at>`, returned and never thrown. It
never tells the caller the value it tried to write. An absent `expectedRevision`
writes anyway, which is what a caller that has not learnt to send one does. An
unknown key and an `operation` row the named operation does not own are one
answer, `undefined`, which the command turns into its own `NOT_FOUND`.

The two settings commands write through it (`setBusinessSetting`,
`commands/settings-write.ts`), so `settings.set_four_eyes_threshold` and
`settings.set_client_sign_off` both move the revision and both answer
`VERSION_STALE` 409 to a stale one. `settings.read` projects the revision on
every row (`SettingView.revision`, filled by `readSettings` in
`reads/settings.ts`).
`tests/records/business-settings.test.ts` holds the writer, including two
administrators writing at once (its `describe` at `:287`), and
`tests/commands/settings-revision.test.ts` holds the command path.

## The operations view (C55)

Two keys, each on its own collection, neither ever an agent's:
`operations:read` opens the operations view (`operations.read`) and
`privacy:manage` records a privacy incident (`privacy.record_incident`). A
holder of one is not a holder of the other. An agent under a live delegation
from a person who holds both is refused both, `DELEGATION_EXCLUDES_OPERATION`,
because neither is in the agent's operation set. The install defaults (the
owner and administrators) are C32's role presets.

The breach drill's notices (`privacy.draft_breach_notices`, C81) are a read
under `privacy:manage`, the incident's own key, so a holder of
`operations:read` alone sees an incident overdue but cannot draft its notices.
The read looks the incident up in the business's own rows and sends nothing.

## Legal documents (C81)

Drafting, approving and publishing a legal document's version are each
`privacy:manage`, the key C55's privacy incident uses, and none is ever an
agent's: an agent under a live delegation from a holder is refused
`DELEGATION_EXCLUDES_OPERATION`. Publishing takes only a version approved as
the bytes it holds (standing gate 5); approval and publication each lock the
version's row and decide from what they read under it. The public read of a
published version asks no key: it is published.

Setting a row of the overseas-services register
(`privacy.set_overseas_service`) is `privacy:manage` too, never an agent's.
The register has one lock per business, taken by every change to it and by
each draft, approval and publication of a privacy policy before it reads the
register, so a change and a policy decision apply in one order. Approval and
publication take the version's row lock first and the register's second; a
change takes only the register's, so the two never wait in a cycle.

Setting a class of the data-class register (`privacy.set_data_class`) is
`privacy:manage` too, never an agent's. It takes the same per-business lock as
the overseas-services register, and a policy's draft, approval and publication
read the classes under it, so the order above holds for both registers.

`operations:manage` moves the first-client gate (S0-5): a gate item recorded
(`operations.record_gate_item`) and the installation's one-way change to real
data (`operations.change_installation_mode`). Both are a person's, never an
agent's. The gate is the installation's, so the grant counts only in the
business that operates it (`ops.installation.operator_business_id`); the same
key in another business on the installation is refused `SCOPE_NOT_GRANTED`.
Each takes the installation's row lock before it checks that, so a refusal
writes nothing. A closed review of the capture pool
(`operations.record_capture_pool_review`, C35 #2018) is recorded the same
way, under the same grant in the same business.

## Agent credentials (API-2)

An agent credential is a standing delegation from the person who issues it to
a fresh agent actor of theirs, with no lease and no run
(`authority/agent-credentials.ts`, migration 0054). `credential.issue` is
`credential:write` and is always the caller's own. Its scope is the ticked
`collection:action` keys, each one the caller holds at business scope when it
is issued, by the grant check's own walk under the access lock
(`CREDENTIAL_SCOPE_WIDENS` otherwise), and never decide, share or manage (`CREDENTIAL_ACTION_EXCLUDED`). It never
holds a money key either (C59's set, `isMoneyKey`, `billing:read` included):
the permission key catalogue (`docs/design-system/CAPABILITY-SLICES.md`) says
an agent may hold none, and every credential is an agent's, so a scope with
one is `CREDENTIAL_MONEY_KEY_EXCLUDED` before any grant walk, on any sign-in.
No credential is held by a person, so no money step-up is asked at issue.
Its expiry is at most `CREDENTIAL_MAX_DAYS` (90) days of 24 hours from the
transaction timestamp that stamps its issue. New database inserts enforce
that ceiling and reject future issue timestamps. Legacy rows remain revocable.
After the last audit wait, issuance asks the issuer's own credential grant,
every ticked key and the credential's expiry again on the database clock.

The secret is derived as a delegation's credential is, under the delegation
credential key, in its own domain (`AGENT_CREDENTIAL_DOMAIN`), so it can never
equal a delegation's. It is in the issue answer only: the row keeps its SHA-256,
the scheme and the key id, the register keeps the answer with the credential
null, and the issuer's replay of the same operation derives it again while the
credential is theirs and live. Replay checks the session, credential expiry
and every stored key after its audit lock wait. A key no longer held across
the business is `CREDENTIAL_SCOPE_WIDENS`, even if a narrower grant remains.
A forbidden key is `CREDENTIAL_ACTION_EXCLUDED`, or
`CREDENTIAL_MONEY_KEY_EXCLUDED` for a money key. Refusal leaves the stored
success unchanged and releases no secret.

`credential.revoke` is `credential:write` too. The issuer revokes their own;
anyone else needs `access:manage` as well, and without it another person's
credential is `NOT_FOUND`, as a foreign or made-up one is. It locks the row,
decides under the lock, sets the revocation once (`CREDENTIAL_ALREADY_REVOKED`
after) and deactivates the agent actor. Ending the issuer's access
(`access.end`) revokes every credential they issued there the same way, by
the person who ended it. Neither command is ever an agent's: an
agent under a live delegation is refused `DELEGATION_EXCLUDES_OPERATION`.

**Using it** (`commands/credential-envelope.ts`). The agent sends the secret
as `Authorization: Bearer` on the agent prefix, and nowhere else: that prefix
never reads a session cookie, and the secret is no sign-in on the person
prefix. A bearer in the credential's form (43 base64url characters, no dot) is
the product's own scheme and never reaches the sign-in provider's verifier.
Every call looks the credential up by its digest in the path's business and
locks the row `for share` (`resolveAgentCredential`), so a revocation either
commits first and the call is refused, or waits for the call. Revoked, past its
expiry, its agent actor inactive, its issuer no longer a member, or never
issued: one answer, `DELEGATION_NOT_LIVE` 401, in plain words, and the same
answer at a business key nobody holds. Each one writes a refused
authentication attempt (owner `delegation`, the digest of the credential's
digest, never the secret).

If a credential write raises after its retry, its transaction rolls back. A
fresh transaction resolves the credential again before recording a `failed`
event as its agent actor. A revoked credential or ended issuer records none;
an expiry during the audit wait takes the event back. Reads and export-limit
refusals add no failed-write event. Failure recording preserves the original
fault and uses the same value-safe digest and fault description as person
commands.

The call runs through the person's command and read envelopes as the agent
actor for the issuing person (`Session.credentialScope`). The audit event, the
register row and anything written carry the agent actor, and the credential row
names the person it acts for. Every grant check asks the key within the ticked
ones and the person's grants as they are now (`subjectsOf`, `askedFor`); the
credential has no sign-in assurance, so a money step-up is never met. It
reaches the rows an agent may reach under a delegation that need no lease
(`CREDENTIAL_REACH`: `task.create`, `task.read`, `task.update`, `task.assign`,
`task.set_scores`, `task.set_adhoc`, `task.set_category`, `task.comment`,
`task.edit_comment`, `task.delete_comment`, `task.propose`,
`run.child_handback`, `onboarding.step_result` and `session.capabilities`), held
to a delegated agent's limits where the handler has them (`updateTask`,
`assignTask`, `commentOnTask`, and `onboarding.step_result`'s agent steps only).
Other operations are `DELEGATION_EXCLUDES_OPERATION`, except `client.list`,
`record.get`, `docs.tree`, `docs.page` and `reference.list`. Those five remain closed and return
`CLIENT_MODEL_USE_OFF` with empty names because standing credentials have no
server-bound model provider. The refusal does not look up the supplied client
or page, so it reveals no content or existence. A client's AI permission alone
cannot enable these reads. Task-delegated reads keep their existing behaviour.
The excluded operations include
`run.revise_state` by name (`OUTSIDE_REACH`), though a run's delegation
reaches it.
A create asks the person's business-wide `task:write` within the ticked keys; it
is audited against the agent and the task's `source` is `agent:api`.
A step result is the agent's, so it records agent steps only: a person or
client-wait step answers `DELEGATION_EXCLUDES_OPERATION` naming `kind`, and the
step's comment has `source` `agent:api` (C41-A in API.md).
`session.capabilities` answers the ticked keys the person's grants still cover,
so a key the person holds and did not tick, or one revoked from them since, is
not listed; `agentActorId` is the acting identity and `personId` the person it
acts for (`readCapabilities`). The pickup agent reaches `task.create` too, and
its one-task delegation never does: `DELEGATION_OUT_OF_PURPOSE`, nothing written
(`authorise`, the `business` row). The app holds a quota per credential, per
person and per business on calls a minute, calls at once and records handed out
a minute (`apps/api/auth/agent-quota.ts`), answered `AGENT_QUOTA_EXCEEDED` 429.
A call counts once, retried or not, and a call outside the reach counts too.
Its records count when its answer is decided, inside its transaction: an
answer that would pass a records limit is refused and rolls back, so calls
let in together cannot hand out more between them than the limit.
The quota is held in each API process, so it multiplies across instances.

API-2 reads project again after acquiring the audit-chain lock, with the same
ticked keys and a fresh standing and grant check. Only that final answer is
audited and counted for the records quota. A grant that expires during the wait
cannot release task content or remain in capabilities; a credential that
expires during either projection keeps the uniform `DELEGATION_NOT_LIVE`
refusal (`commands/credential-not-live.ts`).

## Settings ▸ Access (C32)

Giving and revoking a grant on Settings ▸ Access (`access.grant`,
`access.revoke`) is `access:manage`, the owner's and the administrators' key,
never an agent's. A grant given here is a root grant, to a person with an
active membership, over the whole business or over one client of it
(`scope_kind = 'party'`, `scope_id` the client). Give staff access
(`access.grant_preset`, #2559) is the same key: it gives a staff member each
key of the `staff` preset (`task:read`, `task:write`, `time:write`,
`task:comment`, `person:read`, `docs:read`) as its own business-wide root grant,
through the single grant's key check and path under the same lock, so it gives
nothing a single grant could not. Accepting an invitation still grants nothing. Making a client
(`client.create`) is `record:write`, never an agent's. Changing a client's
privacy settings (`client.set_privacy`, C60) is `privacy:manage`, asked at that
client's party scope, never an agent's. Binding a client's site and pages
(`client.bind_site`, #2316) is `operations:manage`, the operator's key, asked
at that client's party scope the same way, never an agent's. Archiving a client
and bringing it back (`client.archive`, `client.unarchive`, #2209) is
`record:manage` over the whole business, the owner's and the administrators'
key, never an agent's: a grant held at one client does not reach it. Changing
a client's facts (`record.update`, #2642) is `record:write` asked at that
client's party scope, so a grant held at one client reaches that client's
record alone; an agent reaches it under a delegation minted for that client
record or a standing credential with `record:write` ticked, and never on a
client with "no agent edits" on. A client's contacts (#2644: `record.create`
of a person and `record.update` of one, naming the client in
`clientRecordId`; `record.link`, `record.unlink` and `record.set_main_contact`,
naming it in `recordId`) are `record:write` asked at that client's party scope
the same way, and then the person must be that client's contact or the write
is `CONTACT_NOT_OF_THIS_CLIENT` with nothing written; the grant is asked first,
so a caller holding nothing at a client learns nothing of its contacts. A
contact is never given a membership, and a login only as a client's login
(C39-C, below), which seats it with two grants at that client and nothing else.

A client's login (C39-C): `client_login.invite`, `client_login.resend` and
`client_login.revoke` are `access:share` asked at that client's party scope,
a person's and never an agent's, so a teammate holding the key at one client
gives that client's login alone. Accepting the invitation writes no
membership: it issues two root grants to the person, `questionnaire:read` and
`questionnaire:write` at that client's party scope, not delegable, given by
the inviter, whose `access:share` at that client is asked again at the accept.
The person stands as an external party (R4) on the read grant. Revoking ends
every grant the person holds and every delegation they gave, turns off their
acting identity and writes one access ending per login, as `access.end` does,
a login the provider refused as taken included (its mapping already off, and
no one else mapped to it);
it takes the access lock exclusively and asks the caller's key again after its
last wait. An ended login stays refused (`AUTH_ACCESS_ENDED`) whatever its
person holds later: login resolution reads the login's own ending first. Once
every login a person has here has ended, they are the client's contact again,
listed, corrected and invited. The address an ended login signs in with stays
held, here and in every other business, until the endings loop has settled its
ending and the sign-in provider has let the address go: the provider's user is
kept, banned, at a reserved address of its own (or made there, banned, when the
provider has none), and only then is the login's mapping switched off. Until then
their new login goes out under another address on their card; after, the same
address can be invited again, unless another business's login or invitation
holds it. A teammate's ended login keeps its address. A client's services
(#2646: `record.link` and `record.unlink` naming the service in
`serviceRecordId`) are asked at the client the same way, and then the service
must be one of this business's or the write is `SERVICE_NOT_FOUND`; making a
service (`record.create` of type `service`) is `record:write` asked of the
whole business, never an agent's, so a grant held at one client makes none. A
client's tags (#2928: `record.create` of type `client_tag` naming the client in
`clientRecordId`, and `record.link` and `record.unlink` naming the tag in
`tagRecordId`) are `record:write` asked at that client, an agent's only under a
delegation for that client's record or a standing credential with
`record:write`, and refused on a client with "no agent edits" on. A tag named
by id must be one of this business's client tags or the write is
`CLIENT_TAG_NOT_FOUND`. Adding an existing tag by name needs the same client authority.
Making a new name requires a person with business-wide `record:write`, checked
again before commit; client-scoped people and both agent surfaces cannot mint.
`client_tag.rename` and `client_tag.delete` require that same business-wide
person authority. The tag list exposes names and revisions to teammates who
reach a client, plus `canManage` for the management controls. A
client's brand voice answers (#2715) are `questionnaire:write` asked at that
client's party scope: a client person's, on their own client, issued with the
client login (#2723) and never through Settings ▸ Access, which offers
`questionnaire:read` only; `record:write` does not reach them and an agent never
answers. Reading them (`questionnaire.get`) is `questionnaire:read` at that
client's party scope, the owner's and administrators' by default, and an agent's
only under a delegation minted for that client's record: the purpose is checked
on that record and the delegating person's grant at that client's party scope
(`grantScope`, `checkDelegatedAuthority`). Submitting them
(`questionnaire.submit`, #2716) asks the same `questionnaire:write` at that
client's party scope, and an agent never submits. Moving them to a later
questionnaire release (`questionnaire.upgrade`) is `questionnaire:manage` asked
at that client's party scope: the owner's and administrators' on install, or a
teammate's granted it at that client or business-wide; a client login's writes
do not list it and an agent never moves them. Publishing a client's voice pack
(`voice_pack.publish`, #2739) asks the same key at the same scope, and neither a
client login nor an agent publishes one. It also files the pack as a page in the
client's Docs folder (#2934), so it asks the publisher's business-wide
`docs:write` too. **That page is read and changed more widely than the client's
answers:** everyone with `docs:read` reads it and everyone with `docs:write`
changes it, for every client, also a teammate without `questionnaire:read`. A
client login reaches no Docs, and no agent reaches the page wherever it is
moved. Reviewing the pack (`voice_review.verdict`, `voice_review.feedback`, #2740)
is `questionnaire:write` at that client's party scope and its own login's alone: a
person with a role in the business is refused whatever they hold, and so is an
agent. Asking for a refined round and finishing (`voice_review.request_refinement`,
`voice_review.finish`, #4209) are the same. The team's finish
(`voice_pack.mark_ready`) and its read of the client's review
(`voice_pack.feedback`) are `questionnaire:manage` at that client's party scope,
the second a staff member's only. Publishing the pack's edited Docs page
(`voice_pack.publish_page`, #4234) and reading what that would change
(`voice_pack.page`) ask the same key at the client the page's own key names, never
at one the caller names: `docs:write` alone changes the page and never what the
client reads. Writing a finished pack's portrait (`voice_pack.portrait`, #4210) asks
the same key at that client's party scope. Copying the voice app's answers
onto clients (`questionnaire.import`) is `questionnaire:manage` asked
business-wide, the owner's and administrators' on install: a grant of it at one
client copies nothing, and an agent never copies. Reading the
record (`record.get`) asks a live grant of any kind, then whether the caller's
grants reach that client, as `client.list` does. The business's services, the
list a client's card picks from (`service.list`, #2703), ask a live grant
that can reach a client, as `client.list` reaches them: one over the whole
business, or one at a live client. A grant at a task alone reads none. Names only, this business's alone, never an outside
party's or an agent's. The business's client tags (`client_tag.list`, #2928)
are read the same way.
Pasting, changing or clearing a client's Xero ContactID
(`record.set_external_id`, #2643) is `billing:manage`, a money key with the
step-up, asked at that client's party scope, never an agent's: no delegation
carries it (item 2 above, #2649), and the command is declared never an agent's.

Settings ▸ Access also makes an agent credential (API-2, owner check U18) for a
session holding `credential:write`: `credential.issue` with task access only,
`task:read` and `task:write`, the purpose typed and a life of 1 to 90 days. The
secret is drawn once in a read-only field and kept in no outcome line or
storage; the credential made can be revoked there (`credential.revoke`) while
the page is open. `access.read` lists no agent credential, so one made earlier
is revoked from the command line.

Settings ▸ Workflow triggers (C33) reads the business's automations under
`settings:read` (`automation.registry`), and one activation's occurrences and
changes under the same key (`automation.history`, #1741), changes an activation under
`settings:manage` (`activation.change`) and releases a definition version under
`automation:manage` (`definition.release`), each asked of the whole business
and none ever an agent's. A definition carries no client, so a grant at one
client's scope reaches none of the three. Switching an activation to a
schedule or an event starts nothing; a run waits on C52-A's standing approval.
Adopting a version (`activation.adopt`), rolling back
(`activation.roll_back`), turning an automation off (`activation.turn_off`)
and revoking a standing approval (`approval.revoke`) are each
`automation:manage`, asked of the whole business and never an agent's. Only
an adoption grants an approval; `settings:manage` can end one (a change of
the pin, mode, schedule or event, or a switch off), never give one. Each of
the four holds the caller's `automation` grants for share before any
automation row, so a revocation of one waits for the change, and asks the key
again after it has locked the activation, at the clock after that wait: a
grant that ran out while it waited refuses it. Once its rows are written it
takes the audit chain's lock, its last wait, and asks again at that clock,
refusing too if the session that sent it was signed out meanwhile. An
automation that is off is
never approved, so switching one on under `settings:manage` carries no
approval.

Every change to who may do what takes the business's one access lock first
(`lockAccess`, `access:<business>`), before any grant row: a grant given, a
grant revoked on either route, ending a person's access (C58), and an agent
credential issued, before its grant walk. So an issue racing an ending is
refused, or lands first and is revoked by it. The same
grant given twice is one row, and two revocations that would each leave one
holder of business-wide `access:manage` cannot both apply: the second is
`ACCESS_LAST_MANAGER`.

Ending a person's access (`access.end`, C58) is `access:manage` too, never an
agent's. After the access lock it locks every live grant the person holds, in
id order, before any runtime lock (the order one revocation and `task.pickup`
take), then revokes them and every delegation the person gave in one
authority-loss classification (`endPersonAuthority`,
`commands/authority-controls.ts`), revokes every agent credential the person
issued in that business with its agent actor, and ends the membership and the
person's acting identity. The delegations lose their ceiling with the grants and are
revoked with the cause `authority_lost`. Nobody ends the last business-wide
`access:manage` of a person who can sign in.

Resetting a member's lost authenticator (`access.reset_factor`, C59) is
`settings:manage`, never an agent's, behind the caller's own fresh step-up. It
is refused `FACTOR_RESET_REFUSED` unless the caller holds every business-wide
grant the member holds (ORCH66-FACTORM2): no reset upward, owner to owner
allowed. [The API](API.md#resetting-a-members-authenticator-c59) has the rest.

A party-scoped `task:read` grant also reaches live tasks linked to that client
inside the same business, for active staff only: owner, administrator or member.
A contractor needs a member role. Person credentials must still tick `task:read`;
an actor grant needs an active person actor attached to an active staff membership.
External clients still need an explicit task share. Other actions and collections
do not gain this reach.

Task detail, boards, change feeds, attribution and list queries apply the same
client rule. A detail read holds the task's client link until it serves the answer
and rechecks after a concurrent move. Timing still needs `time:write`; losing read
access prevents a new start or log but does not prevent stopping one's own timer.
A client grant on a map never reaches an off-client ticket through that map.
Trashed tasks receive no client reach.

Delegations for one task can use staff client read authority, which narrows when
the grant is revoked, membership ends or the task changes client. Issuing a child
grant retains the stored scope-subset rule: a party grant cannot issue a record
child. `client.list` and the preview continue to check party scope directly.

## Revocation

`grant.revoke` and `delegation.revoke` are the ledger's "existing
grant/delegation revocation controls" as declared operations
([API.md, "The support controls"](API.md#the-support-controls)). The authority
is the grant manager's, within its own ceiling, and no actor gains a power:

- The declaration asks `manage` on tasks at the revoked row's own scope: the
  grant's scope, or the delegation's purpose scope (the `grant.revoke` and
  `delegation.revoke` declarations in `core-wire/src/surface.ts`,
  `authorisedOn: 'target'`; `SCOPE_OF.target`, `commands/prepare.ts`). A manager
  whose `manage` covers exactly that scope reaches the handler. A body naming
  no such row is asked at business scope, so a caller who manages nothing is
  still `SCOPE_NOT_GRANTED` before the handler runs. So is a manager whose
  `manage` does not cover the revoked row's scope (`tests/commands/control-scope.test.ts`).
- `commands/authority-controls.ts` then asks the manager's own ceiling. For a
  grant, the caller must hold its own (collection, action) at a covering scope,
  plus `manage` on that collection at a covering scope when its key is grantable.
  A collection without a grantable `manage` key requires business-wide
  `access:manage` instead. Both grants must be live. For a delegation,
  the same test runs for every (collection,
  action) the delegation reaches, at its purpose scope; a pair on `run` is
  asked on `task` there, since run reach exists only inside a task delegation
  on that task and no one holds `run:manage` (MP-6-2, ORCH34). The delegation's
  collection ceilings exclude actions it cannot exercise. Docs read and write
  are judged at business scope. Where a collection has no grantable
  `manage` key, the caller needs business-wide `access:manage` instead, plus
  every effective action at its own reach. A manager without `share` cannot
  revoke a `share` grant.
- `revokeGrant` and `revokeDelegation` write `revoked_at` and now return the
  instant they wrote, or null when they wrote nothing. A second revocation is
  `TRANSITION_NOT_PERMITTED` for a grant and `DELEGATION_NOT_LIVE` for a
  delegation. A settled delegation is not revoked a second way.
- Nothing is cached. The next call, including a replay of the same operation,
  re-evaluates through `effectiveGrants` or `resolveDelegation` on both entries
  and is refused. A call already admitted finishes in its own transaction
  (I10). `tests/api/controls-revoke.test.ts` and matrix case
  (f) show this before and after. `tests/acceptance/i10-inflight.test.ts` holds
  a read open in its transaction, after `effectiveGrants` admitted it, while
  `grant.revoke` commits over HTTP. The read finishes with its content, and the
  next call is `AUTH_NO_MEMBERSHIP` for an external party or
  `SCOPE_NOT_GRANTED` for a member on a record grant.
- A revocation that leaves an attempt without work authority releases its
  lease and classifies its hold `authority_revoked` in the same transaction
  ([RUNTIME.md, "The work controls"](RUNTIME.md#the-work-controls)). Work
  authority for a claim is `write` on the task collection, the action
  `task.pickup`, `task.heartbeat` and `task.handback` are declared under.
  Losing `read` or `comment` does not end a claim.
- `grant.revoke` also ends a person's own lease. When the revoked grant, or one
  it issued, was the holder's `write` on the task collection, through their
  person or actor subject, and no other live `write` covers the task, the same
  transaction releases the lease and classifies its hold `authority_revoked`,
  with the grant id as the recorded cause (`dependents` and
  `revokeGrantAsManager`, `commands/authority-controls.ts`). A holder whose
  business-wide `write` is revoked while a record-scoped `write` on the task
  remains keeps the lease, and can renew and hand it back (`stillAuthorised`).
- The local seed never classifies. It takes back a grant the seed file no
  longer names by stamping `revoked_at` only (`revokeGrant`), so a rerun that
  would take back a grant a live lease rests on stops before it revokes
  anything and names the grant (`leasesResting`, `scripts/local-seed.mjs`).
  Hand the work back or use `grant.revoke` first.
  `tests/runtime/seed-revoke-live-lease.test.ts` holds it.
- After authority loss the run returns to `planned`. The abandoned hold is
  never revived; a claimant with current authority gets a fresh hold and
  attempt.
- `grant.revoke` and `delegation.revoke` answer with `detail.classifiedHolds`:
  the ids of the reservations the revocation classified (`classifiedHolds`).
- When `grant.revoke` removes the authority a delegation draws on, the same
  transaction revokes the delegation, with `authority_lost` as its recorded
  cause. The bound agent's next call on its still unexpired credential answers
  `DELEGATION_NARROWED`, and nothing is reactivated. An explicit
  `delegation.revoke`, cancellation or supersession, expiry, settlement,
  another agent, another business, an unknown token and a revocation from
  before 0023 answer `DELEGATION_NOT_LIVE`. When more than one terminal fact
  holds, settled comes first, then expired, then the recorded cause
  (`resolveDelegation`, `authority/delegations.ts`).
- A narrowed agent's handback report is retained in two cases (T4 line 76).
  Its delegation was revoked for `authority_lost` (R-B), or its delegation is
  still live and the delegating person's write grant covering the handback's
  task has since expired or otherwise lapsed. The first case is found through
  the recorded cause (`resolveHistoricalDelegation`). The second has no
  recorded cause, because passing time writes none, so it is checked again
  (`resolveNarrowedDelegation`, reached through `narrowedOnLease` in
  `commands/agent-late-handback.ts`). The credential must still resolve live for
  this business and agent, and the authority check on the presented lease's
  own task must answer `DELEGATION_NARROWED`. That answer comes only after the
  decision exclusion, the purpose's collection and action, and the one-task
  ceiling have passed. The check runs again rather than trusting the refusal
  the caller was given. Nothing is revoked and the delegation stays live. In
  both cases the presented lease and fence must be exactly that delegation's
  (`retainHistoricalReport`), and the handback keeps one unaccepted `retained`
  row naming `DELEGATION_NARROWED` and changes nothing else
  ([RUNTIME.md, "Why the lease is fenced"](RUNTIME.md#why-the-lease-is-fenced)).
  Another agent, another business, a forged credential, another task's lease,
  an unknown lease and a wrong fence retain nothing. Only an otherwise valid
  report is kept, and a report claiming actual expenditure is not one. The
  agent entry refuses a non-null `actualMinor` among its operands
  (`parseOperands` in `commands/agent-operations.ts`) before authority is read,
  as `ACTUAL_EXPENDITURE_UNSUPPORTED` 422, so no path retains it. `null` and
  absent are the same request. An outcome or fence of the wrong JSON type is
  refused as an operand before authority, so it never reaches the intake.
  `tests/runtime/historical-handback-intake.test.ts` holds both paths,
  including the grant-expired cases, and sends `actualMinor: 1` on the
  narrowed, retired and grant-expired paths.
- `delegations.revocation_cause` (migration 0023) is one of `authority_lost`,
  `delegation_revoked` or `work_retired`. It is written once with
  `revoked_at` and a trigger fixes it; the first terminal write wins. Rows
  revoked before 0023 keep a null cause.
- `task.propose` with a `lineageId` that is not in the caller's business
  answers `GATE_NOT_FOUND` with a constant reason, so a foreign id and a
  fabricated id get identical bytes (`proposeUnderLocks`,
  `core-runtime/src/propose.ts`).

The other three support controls, `task.cancel`, `task.restart` and
`task.heartbeat`, ask authority the caller already holds and live in the
runtime ([RUNTIME.md, "The work controls"](RUNTIME.md#the-work-controls)).
`task.cancel` and `task.restart` are `decide` on the task named in
`recordId` (T3a, `gate:decide`): a person's decision, refused to every agent,
and a record-scoped `decide` grant is enough (their declarations in
`core-wire/src/surface.ts`). The handler asks `decide` again with the grants
held for share, and cancel's runtime asks `write` and `decide` again at its
locked instant; restart asks `decide` again once `propose` holds its locks.
`task.decide` is asked on the task its gate belongs to (`authorisedOn:
'target'`, the `gateId` lookup in `commands/prepare.ts`), so a person holding
`decide` on exactly that task decides it, until an escalation makes it a
business-scope decision (T3a). `task.pickup`, `task.heartbeat` and `task.handback` are
authorised as `write` on the task their reservation or lease belongs to
(`authorisedOn: 'claim'` in the same declarations), the scope the runtime and
`grant.revoke` ask. A record-scoped writer works their own lease
on that task. An id that resolves to nothing is asked at business scope, so a
foreign and a fabricated id get the same answer (`SCOPE_OF.claim`,
`commands/prepare.ts`). A restart of a live, completed or already restarted
lineage is `TRANSITION_NOT_PERMITTED` 409, the same code a second
grant revocation answers.

AW-05's two answers at the budget stop are authorised the same way as
`task.cancel`: on the task named in `recordId`, `decide` on `billing` for
`run.top_up` and `decide` on `gate` for `run.end_at_budget_stop`. The handler
refuses a run that is not on that task with the bytes a made-up run gets, and
the runtime asks the same pair of the run's own task again under the run's
locks. No agent holds `decide`, and neither row is in the agent's reach. The
seed gives both pairs to `admin` only (`scripts/local-seed.mjs`).

AW-04's `budget.set_planning_cap` asks `decide` on `billing` of the business
as a whole (`authorisedOn: 'business'`), so a `billing:decide` grant on one
task does not reach it: only a business-wide holder, which the seed makes the
owner and administrators. It is not in the agent's reach.

MP-6-2's `run.revise_state` asks `write` on `run` of the task named in
`recordId` (ORCH33: `run:write` is the only key on `run`; its reads stay
`task:read`). The handler refuses a run on another task with the bytes a
made-up run gets. An agent reaches it only under a delegation minted with
`run`, which pickup mints where the delegating person holds `run:write` and
holds to `write` alone; the agent is the recorded actor. The seed gives
`run:write` to the owner and administrators, beside `conversation:write`
(ORCH38).

### A read already under way

A read that started before a revocation may finish (the owner's ruling of
4 October 2026, #470). A read asks its grant when it starts and answers in its
own transaction, so a revocation that commits after that leaves the one answer
the caller was entitled to when they asked. The next call is refused. A grant
that runs out while a read is under way is treated the same way. This is a rule
about reads alone: a write asks again under its own locks before it commits.

Three things are narrower than the rule, and stay so:

- A login whose access here ended while the read ran is refused as ended,
  whatever the read counted (`servedWhileStanding`, `reads/dispatch.ts`).
- `task.read`, `session.portal` and `questionnaire.get` ask standing, judge
  their grant and read their rows in one snapshot (`SNAPSHOT_READS`,
  `reads/execute.ts`), so the answer was true at one instant.
- A list of tasks judges each row inside the statement that reads it
  (`readableTaskCondition`, `core-records/src/authority/readable-scope.ts`), so
  a grant that ended before a later statement reaches nothing in it.

## The restricted worker role

`ops_astro_worker` (0008) exists at the database level with no privilege
anywhere (no schema, no table, no function). The revokes are written out rather
than left implied. A privilege nobody granted and one somebody revoked read the
same in the catalogue, and only one of them was decided (I01 R6). Work reaches
the database through an authorised delegation and the application role, never
through a privilege the worker holds itself.

`tests/tenancy/restricted-calls.test.ts` and `restricted-calls-prefixes.test.ts`
call every table and function as `ops_astro_worker`, beside the application
login, the application group and an outsider, at the full schema and at every
migration prefix ([DATA.md](DATA.md#what-the-tenancy-proofs-are)).

## Attribution by digest (AW-04)

`definition.attribution` asks `read` on tasks the way `gate.pending` asks
`decide`: the door takes any grant, and the statement that reads the runs
keeps only those whose task the caller's `read` covers (`coveredScopes`), so a
record-scoped member sees its own tasks' runs and no other's. It is the team's,
as the queue's alerts and outages are: a client, a contractor and anyone
holding no `read` on tasks get `SCOPE_NOT_GRANTED`, never an empty list. An
agent has no route to it (`DELEGATION_EXCLUDES_OPERATION`). Every row is
labelled pre-review; see [API.md](API.md).

## Trace readers (AW-13)

`trace.read` asks `operations:read` at the task's record scope, then the task's
own `read` in the statement that reads the events (`readableNow`), so a reader
whose task grant covers one client's task gets `NOT_FOUND` for another client's,
and one whose grant is revoked mid-read gets `NOT_FOUND` too. The key is the catalogue's C55 row:
seeded to the owner and administrators, never a member, never an agent. The
ticket's "the second owner after a timed restore rehearsal" is the trace
target's Owner login (the Langfuse contract's recovery operator), an
installation step in the runbook like the export switch; the product keeps no
rehearsal record and asks none.

## The planning allowance (AW-04)

`conversation.allowance` is the drawer's allowance line. Its cap and what is
left are the business's, a sum over every person's planning replies, so it is
the team's (owner, administrator, member) holding `conversation:write`, the
drawer's key, on the whole business, as the tab row asks it
(`reads/allowance.ts`): a client, a member with no drawer, a member whose
drawer grant is one record's and anyone else get `SCOPE_NOT_GRANTED` before any
figure is read. The spend is the caller's own conversation's: a conversation named that
is not theirs is `NOT_FOUND`, the same bytes as a made-up id. No agent route.

## What is not here

This file is the model modules. What calls them is elsewhere, and on this head
all four callers this section used to list as missing are built:

- **The surfaces.** L3 wired `preset.plan`, comments, delegation and settings
  into the command surface and the HTTP boundary ([API.md](API.md)), with a
  second entry point for agents ("The agent's own entry point" in API.md). The
  web client draws them ([WEB.md](WEB.md)). L5's assembled proofs drive them
  ([PROOFS.md](PROOFS.md)). The command line reaches the same routes
  ([CLI.md](CLI.md)).
- **The delegation caller.** `task.pickup` mints the delegation through
  `mintDelegation` (`packages/core-runtime/src/pickup.ts`), and
  `task.handback` settles it ([RUNTIME.md](RUNTIME.md)).
- **The external comment read.** `task.read` serves the shared view to an
  external party and `externalCommentProjection` to every agent ("Reads" in
  API.md). A real external party is enrolled and read over HTTP
  ([The external party](#the-external-party-r4)). The seed enrols one and
  shares a task with it only when rerun with `LOCAL_SEED_SHARE_TASK`. The web
  draws an external party's task page as `SharedTaskDetail`, and the browser
  case `casesR4SharedPage` reads a task as an external person
  ([WEB.md](WEB.md)).
- **The settings commands.** `settings.set_four_eyes_threshold`,
  `settings.set_client_sign_off` and `settings.read` are built and write by
  revision, as [Business settings](#business-settings) says.

What is still absent:

- **No grant-issuing route.** `issueGrant` is still an internal function.
  Revocation has routes: `grant.revoke` and `delegation.revoke`, described
  under [Revocation](#revocation).
- **No exported share operation.** `shareRecord` is reached from the seed and
  the tests only. A `task.share` command, or the gated external assignment of
  minimum contract 3.5, belongs to the commands, surface and apps owners.
- **No external comment in practice.** `task.comment` already holds a
  non-member to `audience: client`, but only on a `comment` grant for the
  task. A share issues `read` alone and no route issues a `comment` grant, so
  a shared party writes nothing of the business's until someone provisions one through
  `issueGrant` ([The external party](#the-external-party-r4)).
- **Which task fields are `shared`** is an owner decision. Nathan's I09
  ruling shares the task's `title` and `state` label; every other field is
  `internal`.
- **No acceptance.** Every mechanism here is implemented and tested; none is
  accepted on the integrated head.
