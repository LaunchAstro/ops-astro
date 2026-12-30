<!-- SPDX-License-Identifier: AGPL-3.0-only -->

# The working slice's API

The HTTP boundary for the local working slice: what it exposes, how a caller
is identified, and how to start and check it.

## Starting it

Run everything from the repository root, with the pinned Node on the path. The
toolchain lives outside the repository; `TOOLCHAIN` below is wherever the run's
`ops-astro-implement-readiness-2026-09-22/toolchain` directory is on this
machine.

```sh
export PATH="$TOOLCHAIN/node-v24.24.0-darwin-arm64/bin:$PATH"
bash scripts/local/db-up.sh   # SLICE-DATA: Postgres on 127.0.0.1:54390
bash scripts/local/auth-up.sh # GoTrue on 127.0.0.1:54391, writes .local/auth.env
node scripts/db-migrate.mjs   # SLICE-DATA: migrations
node scripts/local/db-admit.mjs    # guard and mark it (new database: LOCAL_SEED_MADE_UP=confirm)
node scripts/local/auth-seed.mjs   # the five synthetic logins
node scripts/local-seed.mjs        # SLICE-DATA grants
bash scripts/local/api-up.sh  # the API on 127.0.0.1:8790
node scripts/local/verify-slice.mjs
```

`auth-up.sh` starts Postgres itself if it is not already up, with the same
container name, pinned digest, port and volume `db-up.sh` uses, so the two
converge whichever runs first. Like `db-up.sh`, it replaces a container on
another image or volume (one made before the local database moved to
Postgres 17) and keeps every volume. Whenever it starts Postgres afresh, it
starts GoTrue afresh too, so GoTrue migrates schema `auth` on the new cluster.
Neither script touches the Hub's `supabase_*` containers.

`.local/` holds `db.env`, `auth.env`, `synthetic-users.json`,
`synthetic-agents.json` and `gate.env`. It is gitignored and never enters a
commit. The seed writes the last two. `synthetic-agents.json` holds the agent
identities each business gets and the password each signs in to GoTrue with.
`gate.env` holds the key decisions are signed with. The seed generates them once
and reads them back, because a second
seed minting a new secret would leave every decision already on the chain
signed by a key this deployment no longer holds.

## Routes

Every route is `POST /api/b/:businessKey` + the command's path, and every path
is derived from `COMMAND_SURFACE`: `task.create` is `/api/b/alpha/task/create`.
No path is written by hand. An operation another part declares is reachable
with no edit to the API, and a command with no declaration has no route.

`GET /api/health` is the one exception. It runs a statement and answers from
the result: `200` with `database: "reachable"`, or `503` with
`database: "unreachable"` and one fixed `detail`, "The database did not
answer.", never the database's own message, which can name its address and
port. The cause is logged by its bounded fault code (`faultCode`). It also reports whether the read half
of the surface is mounted. Where the live channel is mounted, `live` is
`listening` only when a probe sent on the runtime login is heard back on the
listener within a second, and `down` otherwise.

| Body               | Meaning                                                            |
| ------------------ | ------------------------------------------------------------------ |
| `operationId`      | Required on every mutation. The repeat-request identity.           |
| `expectedRevision` | Required on a command with an existing record to be stale against. |
| `fields`           | The values the command owns. Reads take neither of the two above.  |

A success is the envelope's outcome: `recordId`, `revision`, `detail`. A
refusal is `{ refused: true, code, names, fixes }` (`refuse` in
`apps/api/app.ts`) under the status the refusal register's own column gives
the code (`statusOf`, `core-records/src/register.ts`). A client branches on the code.
A proxy and a log reader see the status. Neither is derived from the other.

**Admission is the same on both prefixes.** Every generated route goes
through `admit` (`apps/api/app.ts`), which asks in this order:

1. A missing, forged, unsigned or subject-less bearer is `AUTH_UNKNOWN_LOGIN` 401.
2. An expired bearer is `AUTH_SESSION_EXPIRED` 401, before the business key or
   the body is read. So is a session past its 12-hour absolute limit (C58,
   "Sessions" below), or a renewable one idle past 8 hours.
3. A body that is not a JSON object is `COMMAND_BODY_INVALID` 400, whatever
   business the key names. Admission writes one `authentication_attempts` row
   only when the key resolved to a business. Its owner is `person_login` or
   `agent_login`, its outcome `refused` and its code `COMMAND_BODY_INVALID`,
   and it holds the subject only as a digest (`recordBodyRefusal`,
   `identity/authentication-attempts.ts`, which takes a verified subject only).
   A key that names none writes nothing and answers the same bytes. Neither
   case writes an `audit_events` row or stores the body or a credential. A
   body with no canonical form, such as a number too large for a double
   (`1e400` parses to `Infinity`), is `COMMAND_BODY_INVALID` 400 in the same
   way on every prefix: `readObject` (`apps/api/app.ts`) runs
   `canonicalPayload` (`core-digest/src/digest.ts`) over the parsed body, and a throw
   is a body refusal.
4. A key that names no business answers exactly as login resolution answers a
   caller the business does not know: `AUTH_NO_MEMBERSHIP` 403 with login
   resolution's fixes on `/api/b/…`, and `AUTH_NO_AGENT_IDENTITY` 401 on
   `/api/a/b/…`. The fixes are imported, not copied: `NO_MEMBERSHIP_FIXES`
   from `identity/login-resolution.ts` and `NO_AGENT_FIXES` from
   `identity/agent-login.ts`.
5. Anything else reaches the executor, and login resolution runs there,
   inside the serving transaction.
6. Once login resolution admits the caller, the call is charged to its quotas
   (API-3, `identity/quota.ts`, `QUOTAS` or `composeApi`'s `quota`): requests
   in a window and calls at once, per credential, person and business. One over
   is `QUOTA_EXCEEDED` 429, recorded in `authentication_attempts`; a refused
   call is not charged, a request once (`withQuotaScope`), a live stream holds
   its slot until it ends (`liveStream`), presence routes via `withStanding`.
   Agent credentials have their own (`agent-quota.ts`, `AGENT_QUOTA_EXCEEDED`).

`tests/api/boundary-body-admission.test.ts` holds the body refusal and what it
writes. `tests/api/admission-enumeration.test.ts` compares the raw bytes for a
foreign key and a fabricated one on both prefixes, for a valid body and a
malformed one, and holds the expired bearer on every key.

**An absent or mistyped operand is refused by name, not answered as a fault.**
Five operations used to take their request type at its word and answer a
plain-text 500 when an operand was missing. Each now answers
`FIELD_VALUE_INVALID` 422, naming the operand, with a fix line
(`packages/core-commands/src/commands/operands.ts`):

| Operation                                    | Operand                                               | What it has to be                                                                                                                                                                                | Checked at                                                                                         |
| -------------------------------------------- | ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------- |
| `task.create`                                | `fields`                                              | an object of field keys to values, not an array                                                                                                                                                  | `parseRequest`, from `prepareCommand` (`commands/prepare.ts`)                                      |
| `task.update` and the five owning operations | `fields`                                              | an object of field keys to values, not an array                                                                                                                                                  | `parseRequest`, from `prepareCommand` (`commands/prepare.ts`)                                      |
| `task.reparent`                              | `parentId`                                            | a string, or `null` for the top level; absent or any other type is refused                                                                                                                       | `refuseReparentOperands`, from `reparentTask` (`tasks-place.ts`)                                   |
| `task.restore`                               | `batchId`                                             | a non-empty string, the one `task.trash` answered                                                                                                                                                | `parseRequest`, from `prepareCommand` (`commands/prepare.ts`)                                      |
| `task.purge`                                 | none                                                  | no window operand, see below                                                                                                                                                                     | `refusePurgeOperands`, from `purgeTasks` (`tasks-trash.ts`)                                        |
| `task.read`                                  | `recordId`, `historyEventId?`                         | a string, and a history entry's UUID or absent                                                                                                                                                   | the row's `parse`, from `serveRead` (`reads/dispatch.ts`)                                          |
| `task.board`                                 | `board`                                               | a board task's id, or `null` for tasks on no board                                                                                                                                               | the row's `parse`, from `serveRead` (`reads/dispatch.ts`)                                          |
| `task.ledger`                                | `timeZone`, `before?`, `query?`                       | a zone name the server knows (`pg_timezone_names`, exact spelling), a day `YYYY-MM-DD` from 1970 or absent/`null` for the newest days, and `task.search`'s query or absent/`null` for every task | the row's `parse` for the shapes, its `serve` for the zone, from `serveRead` (`reads/dispatch.ts`) |
| `preset.plan`                                | `recordTypeKey`, `presetKey`, `fields[]`              | two non-empty strings, and an array of field objects, which may be empty                                                                                                                         | the row's `parse`, from `serveRead` (`reads/dispatch.ts`)                                          |
| `task.rank`                                  | `afterId`, `beforeId`                                 | each a string or `null`, or absent                                                                                                                                                               | `parseRequest`, from `prepareCommand` (`commands/prepare.ts`)                                      |
| `task.propose`                               | `lineageId`                                           | a string or `null`, or absent to open a new lineage                                                                                                                                              | `parseRequest`, from `prepareCommand` (`commands/prepare.ts`)                                      |
| `task.create`                                | `parentId`, `board`, `boardSection`, `conversationId` | each a string or `null`, or absent                                                                                                                                                               | `parseRequest`, from `prepareCommand` (`commands/prepare.ts`)                                      |
| `task.decide`                                | `gateId`, `versionId`, `recipientPersonId`            | each a string; absent is refused, except `recipientPersonId`, which may be absent or `null`                                                                                                      | `parseRequest`, from `prepareCommand` (`commands/prepare.ts`)                                      |
| `task.accept_plan`                           | `gateId`, `versionId`, `conversationId`               | each a string; absent is refused, except `conversationId`, which may be absent or `null`                                                                                                         | `parseRequest`, from `prepareCommand` (`commands/prepare.ts`)                                      |

`parseRequest` and the two `refuse…Operands` functions are in
`commands/operands.ts`, beside `isFieldMap` and `invalid`, which the read
catalogue shares. A read's operand
check is the `parse` column of its `READ_CATALOGUE` row (`reads/catalogue.ts`).
It answers the read's typed operands (`ReadOperands`) or the refusal, and the
row's `subject`, `authority` and `serve` see only those operands. `ReadRequest`
is the unchecked body.

The `parseRequest` rows are their operations' `WRITE_OPERANDS`
(`core-wire/src/write-operands.ts`), checked once the caller is authorised, an
identifier before the target is read and any other operand after it. So a `lineageId`
on `task.propose` that is neither a string nor `null` is `FIELD_VALUE_INVALID`
naming `lineageId`, and the `COMMAND_BODY_INVALID` branch in `proposeOnTask`
(`commands/tasks-propose.ts`) is not reached through a command.

**A free operand the stores cannot hold is refused by name.** A comment
`body`, a cancel `reason`, a decision `note`, a proposal's `purpose`,
`currency`, `payload` and `step`, a handback's `report` and `successor`, a
privacy incident's `whatHappened`, `foundBy` and `affected`, a legal
document version's `body`, an overseas service's `service`, `receives`,
`where`, `trainsOnIt` and `contract`, a data class's `dataClass`,
`purpose`, `disclosures`, `retention` and `deletion`, a client's `name`, a client's written request's `requestedBy` and `requestLink` (C60), a saved preference's `value`, a map revision's `destination`, `notes`, `addFog` and `addOutOfScope`, and Astra's saved `review` of a page revision, holding U+0000 or an unpaired surrogate, in any string or key, are
`FIELD_VALUE_INVALID` 422 naming the operand. A successor is named by its inner
key (`successor.<key>`). The check runs after authority and before the target
is read, and nothing is written (`FREE_OPERANDS` and
`refuseUnstorableOperands`, `commands/prepare.ts`; the rule is `storableJson`
in `commands/values.ts`). The agent prefix does not pass that door: the
comment body is checked in `writeTaskComment` (`commands/tasks-comment.ts`),
and a handback's `report` and `successor` among its operands, before authority
(`handbackOperands`, `commands/agent-operands.ts`).

**`task.purge` takes no window.** It reads the business's own
`retention_window_days` setting inside the transaction the command is served in
(`retentionWindowDays`, `commands/tasks-trash.ts`), and the cutoff is the
database's `now()` less that many days (`cutoff`, same file). A body that still
names `olderThanDays`, with any value including a valid one, is refused
`COMMAND_BODY_INVALID` 400 naming it (`refusePurgeOperands`). That is the code
any body field the operation does not take already gets
(`refuseIrrelevantTarget`, `commands/prepare.ts`). Nothing is purged and the
refusal writes an audit row. A business with no such row is `NOT_FOUND` naming
`retention_window_days`. A row that is not a whole number of days, zero or
more, is `FIELD_VALUE_INVALID`. There is no default, floor or ceiling.
`tests/commands/purge-retention.test.ts` holds it.
The purge clears the scope (`scope_kind` and `scope_record_id` to null) of any
conversation opened on a task or comment it removes, before the delete; the
conversation, its body and its wrap-ups are kept (0092's scope reference does
not cascade).

**The two windows are written by a command each** (MP-2-11, 0068):
`settings.set_retention_window` and `settings.set_conversation_window`, under
`settings:manage`, against the revision `settings.read` handed back. The
conversation window is seven days or more and never longer than the retention
window (C122-1); either command locks both rows in key order before it
compares, and a value outside that is `FIELD_VALUE_INVALID` naming `value`.
`tests/commands/mp-2-11-business-windows.test.ts` holds it.

A window longer than 2,000,000 days (`LONGEST_COMPUTED_WINDOW_DAYS`) purges
nothing, and it is answered, not refused. No trash is that old, and a long
enough window would take the date arithmetic past the database's calendar
(`cutoff`, `commands/tasks-trash.ts`).

The answer's `detail` is `{ purged, purgedIds, retained, commentsPurged, grantsRevoked }`.
`purged` is a count and `purgedIds` names the purged tasks. `retained` lists
the aged trashed tasks that runtime rows still point at (a proposal lineage, a
planned run, a task envelope or a lease). They are kept, not purged and not
faulted on, because the runtime class is refused (`purgeTrashedRecords`,
`tasks/trash.ts`). Restoring the batch, or a later runtime retention rule, is
what releases them. The purge also removes the purged tasks' comments
(`commentsPurged` counts them) and revokes the record-scoped grants on every
task and comment it removed (`grantsRevoked` counts them). The aged trash is
locked before it is purged, so a restore that commits first keeps its task.

`task.restore` answers with `detail` `{ batchId, restored, restoredIds }`:
`restored` is a count and `restoredIds` names the restored tasks. A parent
outside the batch is locked `for share` for the parent check (`restoreBatch`,
`tasks/trash.ts`), so a concurrent trash of it either takes the restored child
into its own batch or makes the restore refuse `PARENT_TRASHED` 409. This holds
for a trash of any task above the parent as well as of the parent itself,
because `trashSubtree` locks each row it walks and walks again until nothing
new appears. A restored task whose parent is live outside the batch takes that
parent's board, and so do the batch's rows below it.

The `task.reparent` and `task.purge` checks run as their handlers' first
check and the rest in `parseRequest`, so the refusal is registered and audited
like any other command refusal.
The read checks run inside the audited read (the row's `parse`, called from
`serveRead` in `reads/dispatch.ts`), after the system-field and identifier
checks and before the grant check, so a refused read writes its audit row like
any other.
`tests/api/operand-refusals.test.ts` holds the first five over HTTP, absent and
mistyped, and that a well-formed request still succeeds on each. `task.board`
joined them later. A body with neither `board` nor aggregate `mode` is
`FIELD_VALUE_INVALID` 422 naming `board`, as is any `board`
that is neither a string nor `null` (`tests/api/boundary-read-targets.test.ts`).
`task.update` and `task.reparent` joined after final review round 1
(`tests/commands/placement-operands.test.ts`). A `parentId` string that is not an
identifier is the envelope's `NOT_FOUND` (`refuseMalformedIdentifier`,
`commands/prepare.ts`). The five owning operations (`task.assign` and the rest)
joined next: their rows take `fields` as a map, so `parseRequest` refuses an
absent, null, string or array `fields` naming `fields` and nothing is written. An empty map stays
`FIELD_UNKNOWN` (`tests/commands/owning-operation-fields.test.ts`).
On the agent prefix, `task.read` does not go through `reads/dispatch.ts`. A
`recordId` that is present and not a string is refused before any authority,
in the person prefix's bytes. That is `FIELD_VALUE_INVALID` 422 naming
`recordId` on `task.read` (the read catalogue's own `parse`) and `NOT_FOUND` 404
on `task.comment` (`recordIdOperand` in `commands/agent-operations.ts`,
THERMO-RECHECK-2 NNA1). Under a live delegation an absent one is `NOT_FOUND` 404. The check falls back to the delegation's own task, and the row serves only
the task the check was made on (`namedTaskId` in `commands/agent-authority.ts`).

## Who is calling

`Authorization: Bearer <GoTrue access token>`. The adapter verifies the ES256
signature and `exp` against GoTrue's published key set
(`<GOTRUE_URL>/.well-known/jwks.json`, or `SUPABASE_KEY_SET_URL`) and takes
`sub` as `VerifiedSubject { provider: 'supabase', subject }`. The API holds no
secret that can make a token.

A browser holds no token (S0-6c). It posts the token once to
`POST /api/session`, which verifies it and answers `{ ok: true, session }`.
It sets the token as an `HttpOnly`, `Secure`, `SameSite=Lax` cookie scoped to
`/api/b/`, one per sign-in, named from `session` (a digest of the token, not a
secret). Its `Max-Age` is what is left of the session's 12-hour absolute limit
from the first sign-in (below), never more than the 12 (`cookieMaxAge`, C58).
A token past the limit gets no cookie, and a cookie whose token is past it is
`AUTH_SESSION_EXPIRED` 401. A request that carries the cookie needs
`x-ops-astro-csrf: 1` and no cross-site `Sec-Fetch-Site`, or it is
`AUTH_CROSS_SITE` 403. The API reads only the cookie of the sign-in the
request's `x-ops-astro-session` names. Session cookies with none named are
`AUTH_SESSION_MISMATCH` 403. `/api/session/end` clears only the named
sign-in's cookie, so a late sign-out ends no other. When that cookie's token
verifies and names a provider session, it first ends that session for every
business (below) and asks the provider to sign it out (`scope=local`). A
bearer beside it, or a forged or lapsed token, ends nothing but the cookie,
and the answer is `{ ok: true }` whatever the provider says. A bearer is read
first.

**A renewable sign-in** stays signed in while it is used and ends after
8 hours with no input (`SESSION_IDLE_SECONDS`), with no fixed end while it
is used and no 12-hour limit; a sign-out, an ending or the person's access ended still end it at
once. Only
a sign-in the page asks to renew is one: the trade's body
`{ renewable: true, businessKey, refreshToken? }` (any body without
`renewable` is today's trade; a malformed ask is `COMMAND_BODY_INVALID` 400).
The API keeps the provider's refresh token in `ops.session_renewals` and
answers none. The row holds that token and the cookie's access token only
sealed under `SESSION_RENEWAL_KEY` (32 random bytes, base64; AES-256-GCM
bound to the session and the column, `renewal-sealing.ts`), so a reader of
the table finds ciphertext. With no key set no sign-in renews: the trade
answers today's cookie, the renewal answers 503, and the give-back below
writes nothing and only deletes the cookie. A key of the wrong size stops the
server. A row whose tokens do not open under the key (the key was changed) is
`AUTH_SESSION_EXPIRED` at its next renewal; not opening ends nothing itself,
and the row still ends as any row does.
The refresh token comes from the code step that asked to renew, or, for
a login with no second factor, from `refreshToken` in that one body. With a
refresh token kept, the trade sets `ops-astro-session-r-<id>` (`id` a digest
of the provider session) with no `Max-Age`, so closing the browser drops it,
and answers `{ ok: true, session, renewable: true, expiresAt, idleEndsAt }`
(`idleEndsAt` when the idle limit ends, so the page can warn before it);
with none, it sets today's cookie. The door serves that cookie by the idle
rule (`ops.session_refusal`) and keeps it when its token's `exp` passes. A
session already renewing trades a live token past the 12 hours too (a
step-up's, late in a long day), judged by the idle rule; any other token past
them is `AUTH_SESSION_EXPIRED` 401 as before. At sign-out the page gives the
renewable cookie back at `POST /api/b/<key>/account/sessions/renew/end` (the
cookie is sent only under `/api/b/`, never to `/api/session/end`): its session
ends in every business, even when its token has expired, so no copy of the
cookie renews after a sign-out the door refused, and the answer deletes the
cookie. A token that does not verify ends nothing; the answer is `{ ok: true }`.

`POST /api/b/<key>/account/sessions/renew`, with the renewable cookie, its
session header and the CSRF header, takes `{}` or `{ inputSecondsAgo }`
(whole seconds, 0 to the idle limit: when the person last gave input) and
answers `{ ok: true, expiresAt, idleEndsAt }`. The cookie's token must be the
session's current one or the one before it. The current one is renewed at the
provider once it has under 15 minutes left, and the new token set as the
cookie; the one before gets the current token back. No renewal raises a
cookie's assurance: the token a step-up's trade replaced never renews again
(`AUTH_SESSION_EXPIRED`, no provider call, nothing ended), even after a late
answer put it back in the browser; and when the provider's new token carries
a newer second factor than the cookie's (a step-up not yet traded), the
session keeps it and that cookie is refused the same way, then and after, so
no pre-step-up cookie ever holds a token that passes a money action's
step-up check. Any older token is
`AUTH_SESSION_EXPIRED` 401 and ends nothing, and raises the
`renewal-cookie-replayed` security alert, which names no one: the browser
keeps one cookie for every tab, so such a token is a kept copy. The renewal resolves the login as
the door does, before asking the provider and again after; a session idle
past the limit, or whose refresh token the provider refuses (a 400), is
ended in every business, without a further provider call when idle. A provider that does not answer, or answers any other
status (a rate limit, a refused project key) or tokens past what the row
holds, is 503 and changes nothing.

**Which ending.** The page keeps the person's unsaved drafts at the idle end
alone, so the renewal tells that ending from every other one. A session ended
at its idle end, by this renewal or by the sweep that each new sign-in's row
runs, is kept as one (`ops.idle_ended_sessions`, the session id and the time,
nothing else), and its renewal is refused `AUTH_SESSION_IDLE` 401 then and at
every renewal after, also once its row is gone. A sign-out, the cookie given
back, a password reset, a revocation, a second-factor change, a kept copy or a
kept token that does not open is `AUTH_SESSION_EXPIRED` 401, as before. So is
a session ended any of those ways and then left past its idle time: an ending
elsewhere leaves the renewal row, so the idle end keeps no session whose
provider session already ended, and the renewal answers idle only when no
ending of the person's (other sessions ended from another device, a password
reset) covers the token's sign-in. A person-wide ending after the idle end is
read as that ending. Only the renewal answers `AUTH_SESSION_IDLE`, and only to
a verified token of that session; the door answers `AUTH_SESSION_EXPIRED` for
every ending, and the page hands that refusal to its renewal.

Nothing else reaches identity. Not a body field, not a host or forwarded
header, not an `apikey`, not a query parameter. A request carrying `actorId` or
`businessId` alongside its token is a request with those fields nowhere to go.
A missing, forged, unsigned or subject-less token all answer
`AUTH_UNKNOWN_LOGIN`, because telling them apart tells an unauthenticated
caller which guess was closer. An expired token is the one exception and
answers `AUTH_SESSION_EXPIRED` 401. It is not a guess. Its signature verifies
against this deployment's own secret, so the caller learns nothing they could
not already prove and gains the re-login path. A bearer whose signature does not
verify is `AUTH_UNKNOWN_LOGIN` whatever its `exp` says. `hono/jwt` checks `exp`
before the signature, so the adapter verifies a bearer Hono calls expired again,
with the expiry check off, before it answers `AUTH_SESSION_EXPIRED`
(`signatureVerifies`, `apps/api/auth/supabase.ts`).

**Sessions (C58).** A session has no idle limit and an absolute limit of 12
hours from the first sign-in, `SESSION_ABSOLUTE_SECONDS`
(`core-records/src/identity/verified-subject.ts`), set there and nowhere else.
The first sign-in is the earliest `amr` first-factor time GoTrue stamps, which a
refresh carries unchanged, so a later re-sign-in in the same session never
extends the 12; never `iat`, which every refresh moves. A verified bearer
one second past the limit, with no first-sign-in time, or with one more than a
minute ahead of the server's clock, is `AUTH_SESSION_EXPIRED` 401
(`pastAbsoluteLimit`). A session left alone for hours inside the 12 is still
served.

The only first factor is `password`. A session the provider opened from a
mailed link (`amr` `otp`, or `magiclink`, `recovery`, `invite`,
`email/signup`) has no first-sign-in time, so every route answers it
`AUTH_SESSION_EXPIRED`: a link sets a password and signs nobody into content.

A session is GoTrue's `session_id` claim, read by the verifier only when it is
a UUID (`VerifiedSubject.sessionId`), and kept by every refresh. A session the
person has ended (signed out of, ended from another session, or ended by a
factor change) is refused at login resolution from that commit,
`AUTH_SESSION_EXPIRED` 401, before the second-factor check, whatever the
token's own `exp` says. The ending holds in every business the login reaches,
whichever route asked (`ops.ended_provider_sessions`, 0061; each business's
own record is `ended_sessions`, 0057). Ending the other sessions, or a factor
change, also ends every session of the login but the kept one in every
business, seen here or not: a token whose first sign-in (`amr`) is at or
before that ending, or within the minute the provider's clock may run ahead
of the database's (`SIGN_IN_CLOCK_SKEW_SECONDS`), is refused; a sign-in after
that is served (`ops.ended_subject_sessions`, 0063, keyed by a SHA-256 digest
of the subject). So a sign-in in the minute after the ending is refused once.
An agent login's bearer is refused by these endings too, whichever business
ended them (C40). The provider's sign-out, which revokes
the refresh tokens, comes after and cannot undo it. A sign-out this business refuses (it no
longer admits the person) still ends the verified token's own session in
every business and at the provider, and answers the refusal.

The business is named by the path and verified by login resolution. A business
the caller is not a member of and a business that does not exist both answer
`AUTH_NO_MEMBERSHIP` 403 on the person prefix, in the same bytes, for the same
reason an unmapped subject and a missing login refuse identically. The
difference is an inference across a tenancy boundary. The agent prefix does
the same with `AUTH_NO_AGENT_IDENTITY` 401 (step 4 of admission, above).

A key that more than one business holds names none of them. It answers the same
bytes as a key nobody holds, and the answer is not cached
(`createBusinessResolver`, `apps/api/server.ts`). Since migration 0027, Nathan's
approved backstop, `businesses_key_global_idx` makes a business key unique across
businesses, so storage refuses a second business under a held key with `23505`
(`migrations/0027_business_key_global.sql`;
`tests/runtime/storage-backstop-migrations.test.ts`). The resolver's refusal stays
as the check at request time.

`AUTH_NO_MEMBERSHIP` 403 also refuses a mapped person of the business who holds
no membership and no live share. A non-member who does hold a live share, and
no business grant, resolves as an **external party** (R4), and the session's
`roleKey` is null (`resolveLogin`, `identity/login-resolution.ts`).
`shareRecord` (`authority/shares.ts`) issues shares, under the sharer's own
`share` grant. No HTTP route issues one yet (see "Open items" below).

**Signing in without a business key (#1999 PR 1).** The sign-in page sends
the email and password to the provider, then posts the provider's token here
before it trades it for the cookie. Three steps, each a `POST` from the
application's own pages (`x-ops-astro-csrf: 1`, no cross-site
`Sec-Fetch-Site`, or `AUTH_CROSS_SITE` 403), read from `Authorization: Bearer`
alone. None reads or sets a cookie, none takes a business from the body, the
query or a header, and every answer is `private, no-store`
(`apps/api/sign-in-routes.ts`):

- `/api/session/business` finds the one business the subject has a login in
  and runs the door's admission there (`standingOf`, under the second factor
  rule `required`). A member, or a client login whose live shares admit it
  with no membership, gets `{ answer: 'business', key }`. A login with a
  verified factor and a password-only token gets `{ answer: 'code' }` and no
  key.
- `/api/session/factor` takes `{ code }`, and `renewable: true` beside it to
  keep the session's refresh token for a renewable trade, and nothing else
  (another field is `COMMAND_BODY_INVALID` 400). It runs `account.factor.verify` in that one
  business and answers `{ accessToken }`, the upgraded token, alone. A wrong
  code is the factor step's own refusal, with no business named.
- `/api/session/abandon` ends a half-made sign-in. It answers `{ ok: true }`
  for no bearer, a bad one and a good one alike, and a good one's session is
  ended in every business and signed out at the provider.

The page also posts `{ email }` to `/api/session/refused` when the provider
refuses a password (#1452), under the same own-pages check, with no bearer. It
counts one refused password for that address towards the `refused-passwords`
alert, apart from the failed sign-ins the API sees itself. These reports are
limited. No login is looked up. Every well-formed report gets the same empty
204, counted or not. Any other body, or one over 512 bytes, is
`COMMAND_BODY_INVALID` 400.

An unknown login, a login admitted nowhere, a login its business refuses and a
login held in two businesses all get the wrong-password answer:
`AUTH_UNKNOWN_LOGIN` 401, byte for byte the door's. Before sign-in, no answer
names, counts or hints at a business. Where there is nowhere for the sign-in
to go, its session is ended in every business (`ops.ended_provider_sessions`)
and signed out at the provider once, so a replay of the token opens nothing. A
lapsed session (`AUTH_SESSION_EXPIRED`) is left as the door left it. A login in
two businesses is a data error: it is refused, never picked from, and raises
the operator alert `login-in-two-businesses` once per sign-in, by kind alone,
from whichever call writes the ending (`abandon` included), read in the
ending's own transaction. An outage at either
read is 503 and ends nothing, and an ending that fails is 503 too, so the page
sends the step again rather than leave the session live.

The business step holds, shared, the keys every ending and every command's
commit take exclusively: the business's audit chain, the subject, then the
session. An ending, a revoked share or a membership change is either committed
before the admission reads, and refuses it, or waits until the sign-in has
committed, and the door refuses the token's next call. The share rule reads
the transaction's start time, before that wait, so an admission, or an answer
of `code`, that finds one of the person's grants lapsed by the clock since its
start begins again, and the share is judged lapsed (at most three tries, then
503). A standing that changes between the business
found and the code act ends the half-made sign-in as the business step does. The login's businesses
are asked again once the admission commits, so a login made in a second
business meanwhile gets no key (`tests/api/sign-in-race-*.test.ts`).

The read across businesses is `ops.sign_in_businesses(provider, subject)`
(migration 20261208230000): business ids only, run as `ops_astro_sign_in`, a
role taken by name in one transaction on the sign-in login, as the lookup takes
its role. It serves only a subject the provider verifier made for that request
(`madeByVerifier`); a copied or hand-built subject finds nothing. The admission
and the key read run in the one business's own transaction, as the
application, under its row security. With no sign-in login configured the
three steps answer 503.

The verifier names the algorithm itself rather than reading it from the
token's header, so a token nominating `alg: none` verifies against no key.

## What the boundary is not

It holds no authority check. Every refusal in a response came back from the
operation, inside the serving transaction, through the grant path.

It reads no record. The only statement it causes outside `withBusiness` is the
business-key lookup (`createBusinessResolver`, `apps/api/server.ts`), which
reads one column of at most two rows. The tenancy root sits behind forced row
security keyed on a setting the serving transaction has not set yet, so that one
mapping has to come before tenancy. Every statement after it runs through the
wrapper. The one write before the executor is admission's body refusal, which
runs in the resolved business's own `withBusiness`.

It imports no executor. `createApi` (`apps/api/app.ts`) takes all three from
its caller: `executeCommand` and `executeRead` are required, and
`executeAgentCommand` is optional. `ReadExecutor` is `typeof executeRead` and
`CommandExecutor` is `typeof executeCommand`, both type-only imports, so the
real executors pass without a cast. With no `executeAgentCommand` the agent
prefix is not mounted. The one value the boundary takes from an envelope
module is `agentAnswer` (`commands/agent-envelope.ts`), which flattens the
agent's `session.capabilities` answer at the wire. It takes the handle
(`CommandHandle`), because the boundary answers a refusal first, so `app.ts`
passes it with no cast.

## The composition root

`apps/api/server.ts` exports `composeApi(config)`. It builds the served app
with `/api/health`, the boundary and the fault mapping (`server.onError`), and
returns it with the app's business resolver. Every answer under `/api`, a
refusal, a fault and a missing route included, carries
`Cache-Control: private, no-store`, because Vercel's edge network serves the
API (`S0-6 no edge caching`, `tests/api/api-answers-never-cached.test.ts`).
`composeApi` reads no environment, opens no socket and starts no process.
`main()` runs only as the process entry (`import.meta.main`). It reads the
environment, calls `composeApi`, runs restart recovery through that same
resolver, and only then binds the port.
`apps/api/function.ts` is the Vercel function entry. It builds the same
`composeApi` from the function's settings, with no identity route or live
channel, since those belong to a long-running process. A tab's live join
there answers a bare 404, which the web app reads as no live channel: its
pages reread every 30 s and the header marker says how fresh that read is,
not "Reconnecting" (where hosted pages get a live channel is #1242). It owns recovery:
before a request it runs the reconciliation pass for each business
`RECOVERY_BUSINESS_KEYS` names, which a named environment (`OPS_ENVIRONMENT`)
must set, if only to `none`. The pass runs on a connection of its own, and a
request waits on the pass in flight until it ends, since an instance may be
frozen once it answers and a pass frozen in its transaction holds its row locks
(#2240,
`tests/api/the-hosted-function-answers-only-once-its-recovery-pass-holds-no-transaction.test.ts`).
The pass has one deadline, `RECOVERY_WAIT_MS` (2 s) after it starts, over each
business key's lookup and every phase of every business
(`apps/api/pass-deadline.ts`). Nothing starts past it: no business, lookup,
transaction or statement (the longest owed starts first on a later request).
The statement running at it is cancelled with the driver's own cancel request,
whatever it waits on, and its transaction rolls back on the same connection,
which stays in the pool; the server never ends the session. A cancel the
server has not taken within 500 ms could still land on the next transaction,
so that connection is closed from the client side and the pool opens a fresh
one. Before each statement, those transactions also set `statement_timeout`
and `lock_timeout` to the time left plus 250 ms, as a backstop for a cancel
that never arrives, and run their commit-time checks as their last statement,
so the COMMIT has nothing left to wait on
(`packages/core-records/src/tenancy/deadline.ts`,
`tests/tenancy/a-cancel-the-server-has-not-taken-closes-its-connection.test.ts`).
So a pass stalled on a lock, over one business or several, holds no request
much past the deadline
(`tests/api/a-stalled-recovery-query-does-not-hold-health-past-the-request-bound.test.ts`,
`tests/api/two-stalled-businesses-share-one-request-bound.test.ts`,
`tests/api/successive-waits-in-one-transaction-share-the-request-deadline.test.ts`,
`tests/api/a-multi-row-statement-and-a-discovery-read-share-the-request-deadline.test.ts`,
`tests/api/business-lookup-shares-the-request-deadline.test.ts`,
`tests/api/a-cancelled-pass-leaves-the-next-pass-working-on-the-same-pool.test.ts`,
`tests/api/a-lost-cancel-cannot-hold-hosted-health-past-the-shared-request-bound.test.ts`).
The function's logins end a transaction left idle 60 s
(`idle_in_transaction_session_timeout`, set by `scripts/ops/staging-logins.ts`).
Each of its connections closes after `RUNTIME_IDLE_SECONDS` (20 s) idle, so a
migrate window drains
(`tests/api/the-hosted-functions-database-sessions-close-once-idle.test.ts`). It has no admin login. It reads the business key
on `DATABASE_LOOKUP_URL`, a login in the lookup identity (migration 0046), and
with that unset refuses every key. It finds a signing-in login's business on
`DATABASE_SIGN_IN_URL`, a login in the sign-in identity (migration
20261208230000), and with that unset answers the sign-in steps 503. It refuses to start with
`DATABASE_ADMIN_URL` set. It answers only requests whose `Host` and URL both
name `SERVED_HOST`, the environment's own host. Any other, a deployment's
generated address included, is refused 421 before anything is read, so a
promotion leaves the previous deployment serving nothing
(`tests/api/function-entry.test.ts`). An optional `BETA_SERVED_HOST` names
the beta site's host (#3284), answered when the `Host` and the URL both name
it; a request there never runs the recovery pass, so the background work stays
with the code the environment's own host serves. A malformed value, or one
equal to `SERVED_HOST`, stops the function at start, naming the setting.
Tests build the server with `composeApi` (`compose` in `tests/api/fixture.ts`),
so they run the wiring the server listens with rather than a copy of it. A
test that hands the boundary its own executor or recorder calls `createApi`
directly.

`main()` also starts the credential broker (AW-01) when all four of
`MODEL_BROKER_CREDENTIALS_FILE`, `MODEL_BROKER_DESTINATIONS`,
`MODEL_BROKER_ROUTES` and `MODEL_BROKER_INSTALLATION` are set
(`brokerSettings` and `startModelBroker`, `apps/api/model-broker.ts`): custody's
own process, forked with only its credential file and destination list, and
the `model.call` executor over it, handed to `composeApi` as
`executeModelCall`, and the conversation exchange over the same broker as
`answerConversation` (below). None set is no broker, and `model.call` answers
`DEPENDENCY_NOT_LANDED` 501. Some of them, or a malformed one, stops the server
with a problem naming the setting, never its value. The model operations and
their adapters are registered in code there, not configured: the replay
provider is the only one until the real-provider run. Each route in
`MODEL_BROKER_ROUTES` declares its `ceiling`, a whole number of at least 1:
the calls in flight on that route across every business of the installation,
at most (the fair share, "The model call" below). No two routes share a `key`,
since a call names its route by key alone: a list that repeats one stops the
server, and the carried deployment, as malformed (#2091).
Two more settings stop the server at start: a `local` route any of whose
operations sends to a destination that is not a loopback address, and a plain
http destination off this machine. The route that carries a call is the
eligible route itself, never another found by its key.

A carried deployment (#1531) sets `MODEL_BROKER_CARRIER`,
`{"agent":<agent actor id>,"people":[<person id>, ...]}` (`model-carrier.ts`),
with `OPS_AGENT_PROVIDER=ollama`, an Ollama `local` route and
`MODEL_BROKER_INSTALLATION`, and never beside a credentials file or destination
list. Both entries hand it to `composeApi`; a listed person's internal
conversation then gains its agent as a member (`conversation-agents.ts`).

`main()` starts the diagnostic trace export (AW-13, `apps/api/trace-exporter.ts`)
only when `TRACE_EXPORT=on`, the one change an operator makes once
`TRACE_EXPORT_ORIGIN` (the target's bare origin, https unless it is
`127.0.0.0/8` or `[::1]`: plain http would carry the key pair in clear), `TRACE_EXPORT_CREDENTIALS_FILE`
(custody's file for the target's key pair) and `TRACE_EXPORT_KEY_FILE` (the
trace key, at least 32 bytes as hex, in a file no group or other may read)
are staged. Unset or `off`, none of the three is read and the log says
`api: trace export off`. `on` with any of them missing or malformed, or any
other value, stops the server before it listens with a problem naming the
setting, never its value. The exporter's custody starts before the port is
bound; the export then runs every 30 seconds and trace retention every hour
over the recovered businesses (`RECOVERY_BUSINESS_KEYS`), beside the sweep, and
nothing on the wire reaches either
([RUNTIME.md](RUNTIME.md#the-diagnostic-trace-export)).

## Task, board and people operations

The everyday task writes, and the two reads the web's board and task page
use. Each is a row of `COMMAND_SURFACE` (`core-wire/src/surface.ts`), so its route is
the general rule above. Every write also answers the envelope's own refusals:
`OPERATION_ID_REQUIRED` 422, `OPERATION_ID_REUSED` 409, `COMMAND_BODY_INVALID`
400, `FIELD_NOT_WRITABLE` 422 for a system-owned field and `SCOPE_NOT_GRANTED`
403, and a write with a target also `EXPECTED_REVISION_REQUIRED` 422,
`NOT_FOUND` 404 and `VERSION_STALE` 409 (`runCommand` and `replayOrRefuse`,
`commands/envelope.ts`; `prepareCommand`, `commands/prepare.ts`). The table
lists what each adds.

A replay of a stored success answers the authority held now. It takes the same
preparation a fresh call takes, without the target's revision, so a revoked
grant's replay is `SCOPE_NOT_GRANTED` 403 and not the stored result. A person
pickup replay is also released only while its lease is live and the caller's
(`LEASE_NOT_OWNED` 403, `LEASE_EXPIRED` 410, `RESERVATION_NOT_CLAIMABLE` 409).
The register row is unchanged and the audit row is `refused` (`replayOrRefuse`
and `withheldNow`, `commands/envelope.ts`). The lease check is
`pickupReceiptBinding` (`commands/pickup-receipt.ts`), the one statement the agent
pickup replay also uses (`replayPickup`, `commands/agent-replay.ts`).
`tests/runtime/person-replay-current-rights.test.ts` holds it.

An identifier field an untargeted write does not take is refused
`COMMAND_BODY_INVALID` 400 naming it, before authority. That holds on every
untargeted person-path write, including `task.heartbeat`, `task.cancel`,
`task.restart`, `grant.revoke` and `delegation.revoke`, since `4a5e615`. The
fields each write takes are its row's `untargetedIdentifiers` in
`COMMAND_SURFACE`, checked by `refuseIrrelevantTarget` (`commands/prepare.ts`).

A uuid is one identifier however it is cased; handlers compare the lower-case
form. The database's uuid cast takes either case.
Where a handler compares ids as strings it lower-cases them first:
`task.cancel` and `task.restart` (`lineageOnTask`,
`commands/tasks-controls.ts`), `task.decide` (`decide`,
`core-runtime/src/decide.ts`), a person field on the owning operations
(`refusePersonNotHere` and `canonicalPersonLinks`, `commands/tasks-state.ts`)
and the agent's one-task check (`namedTaskId`), and `task.rank` its
`afterId` and `beforeId` (`rankTask`, `commands/tasks-place.ts`).

| Operation                                                                             | Route                                                  | Body                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Refusals it adds                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ------------------------------------------------------------------------------------- | ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `task.create`                                                                         | `/task/create`                                         | `operationId`, `fields`, `parentId?`, `board?`, `boardSection?`, `stateKey?`, `conversationId?`                                                                                                                                                                                                                                                                                                                                                                                                                                                          | `FIELD_VALUE_INVALID` 422 (`fields` not an object, or a value of the wrong type, or `parentId`, `board` or `boardSection` present and neither a string nor `null`), `SOURCE_SPOOFED` 403 (`source`, `intake_state`), `FIELD_UNKNOWN` 422, `TRANSITION_PROTECTED` 422 (naming `state=task.complete` for a `stateKey` in the completed category, which only `task.complete` reaches), `PLACEMENT_IS_DERIVED` 422 (`board_rank` in `fields`; `board` or `board_section` in `fields`, which are sent as the `board` and `boardSection` operands; a `boardSection` on a subtask), `NOT_FOUND` 404 (naming `parent`, `board` for a board not live here, or `state` for a `stateKey` not installed), `PARENT_TRASHED` 409. `stateKey` is optional and names an installed state's key. `parentId` and `board` are stored lower-case. `conversationId?` names the caller's own conversation the task is created from (AW-03): its creation audit event records it as the origin, the create moves the conversation's last activity, and its wrap-up counts the task; another person's, another business's, a purged or a made-up one is `NOT_FOUND` naming `conversationId`           |
| `task.update`                                                                         | `/task/update`                                         | `operationId`, `recordId`, `expectedRevision`, `fields`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | `FIELD_UNKNOWN` 422, `TRANSITION_PROTECTED` 422 (a field another operation owns, or a board change), `FIELD_VALUE_INVALID` 422 (also naming `fields` when it is not an object), `SOURCE_SPOOFED` 403, `PLACEMENT_IS_DERIVED` 422 (`board_rank`, which `task.rank` owns; `board_section` on a subtask)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `task.start`, `task.complete`                                                         | `/task/start`, `/task/complete`                        | `operationId`, `recordId`, `expectedRevision`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | `TRANSITION_NOT_PERMITTED` 409 when the task is already in that state, and on `task.start` also when the task is completed: reopen it first, with a reason                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `task.reopen`                                                                         | `/task/reopen`                                         | `operationId`, `recordId`, `expectedRevision`, `reason`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | `TRANSITION_NOT_PERMITTED` 409 unless the task is completed, `FIELD_VALUE_INVALID` 422 naming `reason` when it is absent, blank, not a string or longer than 500 characters (`reason` is required, 1 to 500 characters), before anything is written                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `task.set_state`                                                                      | `/task/set_state`                                      | `operationId`, `recordId`, `expectedRevision`, `stateId` (the id of one of the business's own task states, as `task.read` names them)                                                                                                                                                                                                                                                                                                                                                                                                                    | `NOT_FOUND` 404 naming `stateId` for a state not this business's (another business's and a fabricated id answer alike); `TRANSITION_NOT_PERMITTED` 409 naming the state's key for a completed target (completion is `task.complete`), for a completed task (reopen it first, with a reason) and for the state the task is already in. `task:write` on the record. Answers `detail.state`, the key                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `task.duplicate`                                                                      | `/task/duplicate`                                      | `operationId`, `recordId` (the old task), `client` (an id, or `null` for none), `title`, `stepNames` (a list of at most 200 names, `[]` for none), `confirmCarried?`                                                                                                                                                                                                                                                                                                                                                                                     | `FIELD_VALUE_INVALID` 422 naming `title` or each `stepNames.<i>` that is blank, over 500 characters or not storable text, or `stepNames` when it is not a list or longer than 200; `NOT_FOUND` 404 for an old task not live in this business or a chosen client that is not one of its clients (another business's and a fabricated id answer alike); `SCOPE_NOT_GRANTED` 403 without `task:read` on the old task or `task:write` at the chosen client (the business for `null`), or without `task:share` at the chosen client when it differs from the old task's (`null` and a client differ); all asked with the caller's task grants held for share, and the refusal writes nothing; `CARRIED_TEXT_NAMES_CLIENT` 409 naming each carried field that names the old task's client by its name in the client model (folded for case, width, spacing and format characters), until `confirmCarried: true`; the refusal names fields only, never the name matched. Person only. Writes a task of the old task's type with the title and client, one subtask per step name and a `duplicated_from` link; the old task is untouched. Answers `detail: { taskId, key }` (MP-4-8) |
| `task.assign`, `task.triage`, `task.set_stage`, `task.set_party`, `task.set_audience` | `/task/assign` and so on, one per name                 | `operationId`, `recordId`, `expectedRevision`, `fields`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | `FIELD_UNKNOWN` 422 (also for an empty `fields`), `TRANSITION_PROTECTED` 422 for a field the operation does not own, `FIELD_VALUE_INVALID` 422 (also naming `fields` when it is absent, null, a string or an array), `NOT_FOUND` 404 naming a person field, or naming `agent` for a delegation that is not the assigner's own; for `agent`, `DELEGATION_NOT_LIVE` 403 and `DELEGATION_OUT_OF_PURPOSE` 403, and `FIELD_VALUE_INVALID` naming `agent` and `assignee` together                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `task.launch`                                                                         | `/task/launch`                                         | `operationId`, `recordId`, `expectedRevision`; a person who holds `task:assign` and directs the task's agent (owns it or holds `agent:assign`) opens a run of it, waiting for the runner, under a task-scoped delegation drawn on their grants for 8 hours; a run no runner took within 15 minutes (`task.read` answers it `unanswered`; while it waits, `boundLeftMs` is the time its bound has left by the server's clock) is ended, its delegation retired, and the fresh run opens; the answer's `detail` is `runId` and `state`, never a credential | `LAUNCH_NO_AGENT` 409, `LAUNCH_CLIENT_TASK` 409 (only internal tasks go to an AI agent for now), `AGENT_NOT_ACTIVE` 409, `SCOPE_NOT_GRANTED` 403 (naming `agent` when the caller may not direct it; an agent caller), `RUN_ALREADY_OPEN` 409 (a run is open and either a runner took it or it is within its 15 minutes), `DELEGATION_WIDENS` 403, `DEPENDENCY_NOT_LANDED` 501 with no delegation key; each writes nothing                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `task.set_scores`                                                                     | `/task/set_scores`                                     | `operationId`, `recordId`, `expectedRevision`, `fields`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | `FIELD_VALUE_INVALID` 422 naming each mark that is not a whole number from 1 to 10 or null, `TRANSITION_PROTECTED` 422 for a field it does not own (MP-4-9)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `task.set_adhoc`                                                                      | `/task/set_adhoc`                                      | `operationId`, `recordId`, `expectedRevision`, `fields`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | `FIELD_VALUE_INVALID` 422 when `ad_hoc` is not true or false, `TRANSITION_PROTECTED` 422 for a field it does not own (MP-4-10)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `task.set_category`                                                                   | `/task/set_category`                                   | `operationId`, `recordId`, `expectedRevision`, `fields`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | `FIELD_VALUE_INVALID` 422 naming `category` when it is not one of the nine `TASK_CATEGORIES` ids or null (null clears it), `TRANSITION_PROTECTED` 422 for a field it does not own, `VERSION_STALE` 409 at a stale revision (MP-4-8, CS-4.16)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `task.share_with_client`, `task.revoke_client_share`                                  | `/task/share_with_client`, `/task/revoke_client_share` | `operationId`, `recordId`, `expectedRevision`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | `SCOPE_NOT_GRANTED` 403 without `access:share`, `FIELD_VALUE_INVALID` 422 naming `client` when the task has no client or nobody stands on it (share only), `NOT_FOUND` 404 for a trashed task (share only) (MP-4-10)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `time.start`, `time.stop`                                                             | `/time/start`, `/time/stop`                            | `operationId`, `taskId`, optional `expectedEntryId` (stop only)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | `SCOPE_NOT_GRANTED` 403 without `time:write`, `time.start` `NOT_FOUND` 404 for a task the caller may not read or that is not here; `time.start` `TRANSITION_NOT_PERMITTED` 409 naming `timer` while the caller's timer runs anywhere; `time.stop` `NOT_FOUND` 404 naming `timer` when none of the caller's runs on that task (MP-4-6)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `time.log`                                                                            | `/time/log`                                            | `operationId`, `taskId`, `duration`, `note?`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | as `time.start` for the task, `FIELD_VALUE_INVALID` 422 naming `duration` unless it is text such as "1h 30m", "90m" or "90" from one minute to a day, and naming `note` unless it is text of at most 2,000 characters (MP-4-6)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `time.set_note`, `time.delete`                                                        | `/time/set_note`, `/time/delete`                       | `operationId`, `entryId`, `note` (set_note)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | `SCOPE_NOT_GRANTED` 403 without `time:write`, `NOT_FOUND` 404 unless the entry is the caller's own and live, `FIELD_VALUE_INVALID` 422 naming `note`; `time.delete` `TRANSITION_NOT_PERMITTED` 409 naming `timer` while the entry runs (MP-4-6)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `tag.create`                                                                          | `/tag/create`                                          | `operationId`, `name`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | `SCOPE_NOT_GRANTED` 403 without `tag:write`, `FIELD_VALUE_INVALID` 422 naming `name` unless it is text of 1 to 40 characters after trimming with no control character, `UNIQUE_VALUE_TAKEN` 422 naming `name` when the business has it in any case, archived or not (the message says which); the answer's `detail` carries `tagId` and `name` (MP-4-11)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `tag.archive`, `tag.unarchive`                                                        | `/tag/archive`, `/tag/unarchive`                       | `operationId`, `tagId`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | `SCOPE_NOT_GRANTED` 403 without `tag:manage` across the business (a person's key: no agent route), `NOT_FOUND` 404 naming `tagId` for a tag not in this business, `TAG_ARCHIVED` 409 naming `tagId` when archiving an archived tag, `TAG_NOT_ARCHIVED` 409 naming `tagId` when unarchiving a live one; the answer's `detail` carries `tagId`. An archived tag leaves `tag.list` and no task takes it; tasks carrying it keep it (#2209)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `task.add_tag`, `task.remove_tag`                                                     | `/task/add_tag`, `/task/remove_tag`                    | `operationId`, `recordId`, `tagId`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | `SCOPE_NOT_GRANTED` 403 without `write` on the task, `NOT_FOUND` 404 for a task that is not here and naming `tagId` for a tag not in this business's vocabulary (remove: or not on the task), `TAG_ARCHIVED` 409 naming `tagId` when the tag is archived (add; remove still takes it off), `UNIQUE_VALUE_TAKEN` 422 naming `tagId` when the task already carries it (add) (MP-4-11)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `task.reparent`                                                                       | `/task/reparent`                                       | `operationId`, `recordId`, `expectedRevision`, `parentId` (or null)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | `FIELD_VALUE_INVALID` 422 naming `parentId` when it is absent or neither a string nor `null`, `PLACEMENT_IS_DERIVED` 422 (its own parent, or any of its descendants), `SCOPE_NOT_GRANTED` 403 when the caller may not write the new parent (asked before the parent is looked up), the board it brings or a live descendant that moves board with it (a business grant covers all), `PARENT_TRASHED` 409, `NOT_FOUND` 404. The task's live descendants move to the new board with it. `parentId` compares case-insensitively and is stored lower-case. The derived board is compared with the task's own case-insensitively, as `task.move` compares it: a reparent within the board the task is already on asks nothing about the board, carries nothing to the subtree and keeps the stored spelling (R5-THERMO-2 = R5-AUTHORITY-4)                                                                                                                                                                                                                                                                                                                                        |
| `task.move`                                                                           | `/task/move`                                           | `operationId`, `recordId`, `expectedRevision`, `board`, `boardSection?`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | `PLACEMENT_IS_DERIVED` 422 (a section on a subtask; naming `board` for a subtask, whose board is its parent's), `FIELD_VALUE_INVALID` 422, `SCOPE_NOT_GRANTED` 403 when the caller may not write the destination board (asked on the board's record, before the board is looked up; a business grant covers every board) or a live descendant, `NOT_FOUND` 404 naming `board`. The task's live descendants move with it; a task moved to another board ranks after that board's last task, and a section change within its board keeps its rank. `board` compares case-insensitively on both sides, the sent one and the stored one: a move to the task's own board in any case keeps the stored spelling and makes no re-rank and no carry, even for a board stored in upper case before sent boards were lower-cased; a move to another board stores it lower-case                                                                                                                                                                                                                                                                                                         |
| `task.rank`                                                                           | `/task/rank`                                           | `operationId`, `recordId`, `expectedRevision`, `afterId?`, `beforeId?`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | `FIELD_VALUE_INVALID` 422 naming `afterId` or `beforeId` when present and neither a string nor `null`, `SCOPE_NOT_GRANTED` 403 when the caller may not write a neighbour (asked before it is looked up), `PLACEMENT_IS_DERIVED` 422 when neither neighbour is sent (naming `board_rank`) and naming `neighbour` when a neighbour is the task itself, both name one task, they are out of order, they are not adjacent (another live sibling sits between them: read the list again) or there is no rank left between them, `NOT_FOUND` 404 naming `neighbour` when one is not a live sibling (same parent, or top level on the same board). With only `afterId` the task goes directly after it, and likewise before `beforeId`; `afterId` and `beforeId` compare case-insensitively, so a uuid in either case names one task                                                                                                                                                                                                                                                                                                                                                |
| `task.trash`                                                                          | `/task/trash`                                          | `operationId`, `recordId`, `expectedRevision`, `onlyRecords` (optional: the ids of every record to trash, the task among them)                                                                                                                                                                                                                                                                                                                                                                                                                           | `SCOPE_NOT_GRANTED` 403 when a live descendant is not covered (below); with `onlyRecords`, `TRASH_SUBTREE_CHANGED` 409 when the walk finds a live record the list does not name, and `FIELD_VALUE_INVALID` 422 for a list that is not ids naming the task; the answer's `detail` carries `batchId`, which `task.restore` takes, and `trashed`, the count                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `task.delete`                                                                         | `/task/delete`                                         | `operationId`, `recordId`, `expectedRevision`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | `task:decide`, a person's alone; `SCOPE_NOT_GRANTED` 403 when a live descendant is not covered, as for `task.trash`; `TASK_NOT_DELETABLE` 409 for a subtree with money, run or client history (below); the answer's `detail` carries `batchId`, which `task.restore` takes, and `deleted`, the count                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `task.board`                                                                          | `/task/board`                                          | `board`, required: a board id, or `null` for the unboarded tasks                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | `SCOPE_NOT_GRANTED` 403, `NOT_FOUND` 404 for a board not live here and for an external party, `FIELD_VALUE_INVALID` 422, `FIELD_NOT_WRITABLE` 422; answers `{ ok: true, tasks, changedAt, viewer, owed, myAgents }` (`myAgents`: the agents the reader may hand a task to, whatever rows are served), with `withheld` for a collection-wide reader                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `person.list`                                                                         | `/person/list`                                         | `{}`; it takes no fields                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | `SCOPE_NOT_GRANTED` 403 without `read` on `person`, `FIELD_NOT_WRITABLE` 422; answers `{ ok: true, persons: [{ personId, name }] }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `task.mentionable`                                                                    | `/task/mentionable`                                    | `{ recordId }`, the task by its identifier or key                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | `NOT_FOUND` 404 when the caller cannot read that live task; answers `{ ok: true, persons: [{ personId, name }] }`: the staff who can read the task's internal comments (the check `task.comment` makes of a mention), of those the caller may see (`person:read` across the business, as `person.list` asks), so a reader refused the people directory is told nobody (#1245)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `tag.list`                                                                            | `/tag/list`                                            | `{}`; it takes no fields                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | `SCOPE_NOT_GRANTED` 403 without `read` on `task` across the business (a reader held to one client's records included); answers `{ ok: true, tags: [{ id, name }] }`, by name, archived tags left out (MP-4-11, #2209)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `task.todos`                                                                          | `/task/todos`                                          | `{}`, `{ person }`, `{ client }`, or their intersection `{ person, client }`, each a uuid (MP-7-2)                                                                                                                                                                                                                                                                                                                                                                                                                                                       | `SCOPE_NOT_GRANTED` 403 without `read` on `task` across the business (a reader held to one client's records included); `FIELD_VALUE_INVALID` 400 for a malformed id; `NOT_FOUND` 404 for a person who is no active member here or a client outside the caller's permitted `client.list` vocabulary (another business's and a made-up id alike); answers `{ ok: true, todos: [...] }`: the reader's own open tasks on any board, a teammate's (`person`), every one under a permitted client (`client`), or their intersection; explicit `person` also requires business-wide `person:read`, each a task summary with `tags`, `waitingComments`, `category` and `whoseMove` (MP-7-1)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `task.ledger`                                                                         | `/task/ledger`                                         | `timeZone`, `before?`, `query?`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | `SCOPE_NOT_GRANTED` 403, `NOT_FOUND` 404 for an external party and for a member who is not internal (the shared view carries no history), `FIELD_VALUE_INVALID` 422 naming `timeZone`, `before` or `query`, `FIELD_NOT_WRITABLE` 422; answers `{ ok: true, days, earlier }`: up to seven days in the reader's zone, newest first, each with its applied task writes newest first (reads, refusals, replays, `task.heartbeat` and trashed tasks left out), and whether an earlier day has any; with `query`, only the events of the tasks C1's `searchTasks` finds, up to its bound of 500 best, and `more` when the reader's own matches go past it (MP-8-4, `reads/ledger.ts`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `team.list`                                                                           | `/team/list`                                           | `{}`; it takes no fields                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | `SCOPE_NOT_GRANTED` 403 without `read` on `person`, `NOT_FOUND` 404 for a client of the business (the Team panel is staff only, MP-7-10); answers `{ ok: true, you, people: [{ personId, name, availability }] }`, `you` the reader's own person, staff only, `availability` null or `{ state, reason }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `chat.send_direct`                                                                    | `/chat/send_direct`                                    | `operationId`, `teammateId`, `body`, `mentions?`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | C71-D: a direct message to a teammate, written as a `task_comment` record with audience `direct` anchored to the pair's one `team_conversation` (found or started under a lock on the pair); `SCOPE_NOT_GRANTED` 403 without `comment` on `chat`, or for a person with no membership; `NOT_FOUND` 404 for a teammate who is not staff here (a client's person, the sender, another business's person); `FIELD_VALUE_INVALID` 422 naming `body` for an empty one; audited as the tracked action `comment created (audience: direct)` with ids and no body; the send moves the sender's own read marker; answers `{ recordId: conversationId, detail: { conversationId, commentId } }`; CS-7.42: `mentions`, a list of person ids, is checked as `task.comment`'s is: each must be a current member of the conversation, or `MENTION_NOT_READABLE` 422 before anything saves (`FIELD_VALUE_INVALID` 422 naming `mentions` for anything but a list of ids); each other person named is raised a `mention` inbox item about the conversation (`subjectRecordId` the conversation, `factId` the message), emailed by the batched mention rule                                     |
| `chat.mark_read`                                                                      | `/chat/mark_read`                                      | `operationId`, `conversationId`, `upTo`, `threadId?`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | C71-D: the reader's own read marker on a conversation they are a current member of, moved to `upTo` (ISO time of the newest message they saw), never back and never past now; self-scoped like `inbox.seen`, no grant asked, not audited (CS-7.25); `NOT_FOUND` 404 for anyone else's conversation; `FIELD_VALUE_INVALID` 422 naming `upTo` when it is not a time; it also closes the reader's own open mentions in what was shown (#4055): the conversation's own messages up to `upTo`, or with `threadId`, a thread's first message, that thread's, which leaves the marker where it is; a send closes none; `NOT_FOUND` 404 for a thread they cannot read                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `task.mark_read`                                                                      | `/task/mark_read`                                      | `operationId`, `recordId`, `upTo?`, `audience?`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | #4055: moves the caller's own marker on the task (#4058) and closes their open mentions on the task's messages posted at or before `upTo` (the newest message shown, its `posted_at` as `task.read` gave it), only those of `audience` (`internal` or `client`) when it is sent, and their open assignment of the task, which is all it does with no `upTo` (#4070); staff only, self-scoped like `inbox.seen`, no grant asked, not audited; `SCOPE_NOT_GRANTED` 403 for a person with no membership; `NOT_FOUND` 404 for any task the caller cannot read, a trashed one and anything that is no task; `FIELD_VALUE_INVALID` 422 naming `recordId`, `upTo` or `audience`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `task.unread`                                                                         | `/task/unread`                                         | `{}`; it takes no fields                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | #4058: `{ ok: true, unreadTasks: [{ recordId, key, title, unread, mentions, firstMessageId }] }`, newest first: the tasks the caller made, is assigned to, wrote in or was mentioned in, can read now, and where others' messages after their marker or an open mention wait; `SCOPE_NOT_GRANTED` 403 for a caller holding nothing; `NOT_FOUND` 404 for a client's person and an agent's key                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `inbox.mark_read`                                                                     | `/inbox/mark_read`                                     | `operationId`, `itemIds`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | #4055: closes the caller's own open mentions, replies and assignments (#4070) among up to 500 entries of `inbox.read`; an entry that is owed, somebody else's or unknown closes nothing and is not told apart; staff only, self-scoped, not audited; `SCOPE_NOT_GRANTED` 403 for a person with no membership; `FIELD_VALUE_INVALID` 422 naming `itemIds`; answers `{ detail: { closed } }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `chat.start_group`                                                                    | `/chat/start_group`                                    | `operationId`, `name`, `members`, optional `open`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | With `open: true`, creates a discoverable staff channel of kind `channel`, permits no invitees, and normalises its unique live channel name to lowercase ASCII letters, digits and hyphens (1 to 80 characters). Otherwise C71-G: a group conversation, a `team_conversation` record of kind `group` with its name and creator, and a member row for the creator and each teammate; `SCOPE_NOT_GRANTED` 403 without `comment` on `chat`, or for a person with no membership; `FIELD_VALUE_INVALID` 422 naming `name` (1 to 80 characters, no control character) or `members` (a list of two or more distinct person ids, at most 100, the creator not among them); `NOT_FOUND` 404 when any of them is not staff here (a client's person, an agent, another business's person); audited as `conversation started (audience: group)` with ids and no name; answers `{ recordId: conversationId, detail: { conversationId } }`                                                                                                                                                                                                                                                 |
| `chat.send_group`                                                                     | `/chat/send_group`                                     | `operationId`, `conversationId`, `body`, `mentions?`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | C71-G: a message into a group the sender is a current member of, through the same path as `chat.send_direct`, with audience `group`; `SCOPE_NOT_GRANTED` 403 without `comment` on `chat`; `NOT_FOUND` 404 for any other conversation (not a member, a direct one, another business's); `FIELD_VALUE_INVALID` 422 naming `body` for an empty one; audited as `comment created (audience: group)` with ids and no body; the send moves the sender's own read marker; answers `{ recordId: conversationId, detail: { conversationId, commentId } }`; CS-7.42: `mentions` as on `chat.send_direct`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `chat.rename_group`                                                                   | `/chat/rename_group`                                   | `operationId`, `conversationId`, optional `name`, optional `about`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Requires name, about or both; changes only supplied fields. `about` is plain text up to 2,000 characters, with newlines but no other controls. Channel names retain the creation rules and uniqueness. C71-G: a group or channel’s metadata, by a current member who started it or anyone holding `manage` on `chat` (the owner and administrators), in it or not, which tells them who is in it and never a message; no grant asked at the door, the handler asks; `NOT_FOUND` 404 for a group the caller is not in and does not hold the key over; `SCOPE_NOT_GRANTED` 403 for a member who neither started it nor holds the key; `FIELD_VALUE_INVALID` 422 naming `name`; audited as `conversation renamed` with no name                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `chat.change_members`                                                                 | `/chat/change_members`                                 | `operationId`, `conversationId`, `add?`, `remove?`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | C71-G: people added to or removed from a group, by the same people and with the same refusals as `chat.rename_group`; `FIELD_VALUE_INVALID` 422 naming `add` or `remove` when neither names anyone, one names someone twice or in both, `add` names a current member or the caller, or `remove` names the caller (who leaves instead); `NOT_FOUND` 404 when `add` names someone not staff here or `remove` someone not in it; an added member reads from the change on, a re-added one from the new join only, a removed one nothing written after; audited as `conversation members changed`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `chat.leave`                                                                          | `/chat/leave`                                          | `operationId`, `conversationId`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | C71-G: the caller's own membership of a group ends; self-scoped, no grant asked; `NOT_FOUND` 404 for a conversation they are not a current member of, or a direct one; they read nothing written after; audited as `conversation members changed`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `chat.channels`                                                                       | `/chat/channels`                                       | `{}`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Staff with `chat:comment` discover only live channels in their business. Answers `{ ok: true, channels: [{ conversationId, name, about, memberCount, joined }] }`; no messages or member identifiers.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `chat.react`                                                                          | `/chat/react`                                          | `messageId`, `emoji`, `present`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Set the caller's own reaction to its desired state. Emoji are 👍, ❤️, 😂, 🎉, 👀 and 🚀. Current staff holding `chat:comment`, in the message's current join window, only. Repeated adds and removals are idempotent. Clients, agents, non-members and foreign messages are refused.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `chat.join`                                                                           | `/chat/join`                                           | `operationId`, `conversationId`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Adds only the caller to an open channel under `chat:comment`. Private groups, direct conversations and foreign channels are `NOT_FOUND`. Current members keep their join boundary; rejoining starts a fresh window. Answers `{ recordId: conversationId, detail: { conversationId } }`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `chat.conversations`                                                                  | `/chat/conversations`                                  | `{}`; it takes no fields                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | C71-D: `SCOPE_NOT_GRANTED` 403 without `comment` on `chat`, `NOT_FOUND` 404 for a client of the business; answers `{ ok: true, conversations: [{ conversationId, kind, name, about, creatorId, createdAt, members, joinedAt, lastRead, lastMessageAt, unread, mentions }] }`, the reader's own conversations only (their membership is the query's filter, the owner's and administrators' included), `unread` the others' messages after the reader's marker, `mentions` the reader's open mentions there as `inbox.count` holds them (#4057), `joinedAt` the reader's own current join, null once they have left a group                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `chat.messages`                                                                       | `/chat/messages`                                       | `conversationId`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | C71-D: one conversation's messages, `{ ok: true, conversationId, lastRead, messages: [{ id, authorId, author, at, body, reactions: [{ emoji, count, mine }] }] }`, oldest first, written while the reader was a member; `NOT_FOUND` 404 for a conversation the reader is not in, another business's included                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `account/availability` (person prefix only; not a surface command)                    | `/account/availability`                                | `state`, `'available'` or `'away'`; `reason`, 1 to 140 characters, away only                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | the person's own row, named by the session and never the body; `COMMAND_BODY_INVALID` 400 for any other field, `FIELD_VALUE_INVALID` 422, `NOT_FOUND` 404 for a client; no agent route; audited as `availability.set` with its row in one transaction, and a refusal of a signed-in person audited refused; answers `{ availability }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |

`task.assign` takes the `assign` action, `task.set_party` and
`task.set_audience` take `share`, and every other write here takes `write`, all
on `task` (their `COMMAND_SURFACE` rows). The three reads take `read`: the board
and the ledger on `task`, the list on `person`. A rank is always placed between neighbours and never sent as a
number. The handlers are the cases of the same name in `commands/handlers.ts`
and `reads/dispatch.ts`; the manifest below cites each one. On the agent prefix
all of these answer `DELEGATION_EXCLUDES_OPERATION` 403.

**Assign to AI.** `task.assign` sets a task's assignee to a person
(`assignee`) or to an agent (`agent`, a delegation id, migration 0082), one
kind at a time: either clears the other, and unassigning (`assignee: null`)
clears both. Only the delegation's own person
assigns it (another person's, a manager's included, is `NOT_FOUND`, as an
unknown id is), and only while it is live and minted for this very task. The
delegation row is read `for share` under the task lock, so a racing revoke
is seen or waits. Any revoke, explicit or by the runtime, clears the
delegation from every task holding it (tasks only), one applied `task.assign`
audit event per task, in the revoke's own transaction. Four eyes counts an
agent assignee as its delegating person. `task.read` answers `agent` (the
delegation, its purpose, the accountable person and whether it is live) to
that person only, null to every other reader, and `myAgents` (the reader's own
live delegations for this task); an agent reader is sent neither. Assignment
starts no run.

**A task an agent holds is completed after review** (MP-4-15, BOARDS P-30).
`task.complete` on a task whose `agent` is set moves it to the business's
unstarted state (Needs review, where a person confirms the agent's work),
answering `detail.state` with that key and `completedAt` null, with no step
archived; on a task already in the unstarted state it completes as any task.
The board tick, the status select and the Projects panel's tick all send
`task.complete`, so they agree. The answer names the state only, never the
agent. An agent never sends `task.complete`.
`tests/commands/task-complete-agent.test.ts` holds the cases and the three
crossings.

**`task.trash` asks `write` on the task and on every live descendant the walk
reaches.** A business-scoped grant covers them all. Otherwise each descendant
needs its own record-scoped grant. If any is not covered, the answer is
`SCOPE_NOT_GRANTED` 403 with no names and no count, and nothing is trashed
(`refuseUnreached`, `commands/tasks-trash.ts`, called from `trashSubtree` in
`tasks/trash.ts` between the walk and the update).

**`task.trash` with `onlyRecords` trashes only what the caller named** (#2523).
After that authority check, still between the walk and the update and under
the walk's row locks, a live record in the subtree that the list does not name
refuses the whole trash: `TRASH_SUBTREE_CHANGED` 409, with no id and no count,
and nothing is trashed. A caller that read the task first (the demo data's
removal, #2505) so never trashes a subtask filed
after it looked, or one it cannot read. Without `onlyRecords` the whole subtree
goes, as before.

**`task.delete` is a person's delete: the bin under `decide`, refused for a
task with history** (#2345, `deleteTask`, `commands/tasks-delete.ts`). It asks
`decide` on the task and on every live descendant the walk reaches, as
`task.trash` asks `write`, so a writer and an agent credential are refused.
Before anything is stamped it refuses `TASK_NOT_DELETABLE` 409 when the task or
a subtask carries history a bin would hide: naming `work` for proposed or
approved work, a hold, envelope, spend, model call, run or launch (a planning
envelope or model call on a conversation naming the task counts), with the fix
"Cancel its run instead, or complete the task", or naming `client` for a
client link, with "Complete it instead". The refusal writes nothing and the
task stays readable. Otherwise the subtree is trashed as one batch and the
answer's `detail` is `{ batchId, deleted }`: the batch `task.restore` takes
back, and the count.

**`intake_state` and `source` in `fields`.** On `task.update`, `intake_state`
with any value, `accepted` included, is `TRANSITION_PROTECTED` 422 naming
`intake_state=task.triage`; `source` is `SOURCE_SPOOFED` 403. On `task.create`
both are `SOURCE_SPOOFED` (`SPOOFABLE_ON_CREATE`, `SPOOFABLE_ON_UPDATE` and
`refuseSpoof`, called from `createTask` and `updateTask` in
`commands/tasks-write.ts`). Either answer writes nothing. The audit row keeps
the field's name alone, as for every client-data command, and never the value.
By root ruling, the transaction contract's
T1-N3 and contract-ledger row D03 take precedence here over the older
minimum-contract 6.1 wording, which answered `SOURCE_SPOOFED` to
`intake_state: accepted` on any write.
`tests/acceptance/protected-fields.test.ts` holds both, in "D03: intake_state on
task.update names task.triage; task.create keeps SOURCE_SPOOFED".

**A top-level key naming a system field is `FIELD_NOT_WRITABLE` 422**, by name.
The list is the envelope's own (`SYSTEM_OWNED_FIELDS`) plus every installed
field whose `field_defs.write_mode` is `system`, which today adds
`completed_at`, `key`, `task`, `edited_at`, `on_behalf_of` and
`machine_category`
(`SYSTEM_OWNED_FIELDS` and `claimedSystemFields`, `commands/prepare.ts`). It
applies on the person prefix, on the agent prefix and on every read. A nested
key is the operation's own question: `fields.completed_at` is the field engine's
refusal, and `fields.source` stays `SOURCE_SPOOFED`.
`tests/api/boundary-system-fields.test.ts` holds it.

**`task.board` names its board or asks for none.** `board: null` lists the
business's unboarded tasks. A board id must name a live task in the caller's
business. A foreign, fabricated, malformed or trashed board is `NOT_FOUND` 404,
the same body as any unknown record, audited in the caller's business with no
subject, and never answered as an empty list (the `serve` of the `task.board`
row and `boardExists`, `reads/catalogue.ts`; minimum contract 8.2 cases 1 and
3).
`tests/commands/board-not-found.test.ts` holds it. `WRONG_BUSINESS` stays
registered and unproducible (minimum contract 4.4, as corrected 14 September
2026): a cross-business probe is `NOT_FOUND` to the caller and `NOT_FOUND` in
the prober's own audit (`UNPRODUCED_CODES`, `core-records/src/register.ts`).

**`task.board` answers what the caller's grants reach.** A member holding
`task:read` on the whole collection gets every task and `withheld`, how many
of the board's tasks their grants do not reach, never which (B-22, the
withheld count of 14 September 2026); that grant reaches every task, so it is
0 today. A member holding `task:read` only on some tasks is admitted too (the
row's `declared-within` authority, `reads/dispatch.ts`) and gets those tasks,
filtered inside the query by `readableScope`
(`core-records/src/authority/grants.ts`), and no `withheld` at all: such a
member is a client login under owner answer 22, and other clients' tasks are
never counted for them. An external party is never admitted this way: its
share opens the shared task, and the board stays `NOT_FOUND` with no count.
Another business's tasks are neither listed nor counted. Every admitted
answer carries `changedAt`, when the newest task served last changed (the
board's freshness stamp, MP-5-7), or `null` when none is served. It comes
from the same query as the tasks, so a newer task the caller cannot read, on
another client's work or in another business, never moves it; no refusal
carries it. `tests/reads/mp-5-board-isolation.test.ts` holds it, across three
crossings.

Each row `task.board` answers is the task's summary with what the Projects
board's cells draw (MP-5-8): `rank`, `stage` and `clientSet`. The stage and
the client mark are the stored slots. The rank is worked out at read
(`reads/board-rank.ts`, with MP-4-9's derivation) over the open tasks in the
caller's scope, the same scope the one grant read admitted the board with, so
a task's #N on the board is its #N on its page; a step archived by its
parent's completion is not open (MP-4-15). `tests/reads/mp-5-8-board-columns.test.ts`
reads each row's rank, stage and client mark back against `task.read` and
holds the crossings; `mp-5-8-board-rank-steps.test.ts` reads an archived
step back.

Each row also carries `client` (the Clients row door): the task's client as
`{ clientId, name }`, by `task.read`'s and `client.list`'s rule, so only where
the caller's grants reach that client (a grant across the business, or one on
the client). A task under a client the caller does not reach reads `null`
beside `clientSet: true`, never the id or name `client.list` withholds; a task
under none reads `null`. Asked only of the rows served
(`commands/task-content.ts` `withBoardClients`). The Projects board names its
Client column and facet from it, and a Clients row door opens
`/projects/?f=client:"<name>"`. `tests/reads/board-row-client.test.ts` reads it
back against `task.read` and `client.list` and holds the crossings: another
business, another client, a task holder without the client, and the agent.

Each row also carries `actualMinutes` (MP-5-8's Actual column): every
finished minute logged on the task (MP-4-6), summed at read over the rows
served (`reads/board-time.ts`), the total `task.read`'s `time` answers: one
number, no names. It is 0 for a task with no time; a running timer adds
nothing until it stops. `tests/reads/mp-5-8-board-actual.test.ts` reads it
back and holds the crossings.

Each row also carries `estimateMinutes` (MP-4-8, the Estimates column and the
burn bar's measure) and `pageLink` (MP-4-12, where the row's hover door goes),
each the task's own stored value as `task.read` answers it, null when not set.
`tests/reads/mp-5-8-board-estimate.test.ts` reads both back and holds the
crossings.

Each row also carries `category` (MP-4-8, CS-4.16): the id `task.set_category`
stored, null for none, as `task.read` answers it; the board draws it as its
label (`TASK_CATEGORIES`) on the category chips.
`tests/commands/task-set-category.test.ts` reads it back.

Each row also carries `statePosition` (MP-5-11): the `position` of the
task's state record, read in the same join as the state, so the Projects
board groups its rows in the workflow's order and a reordered workflow is the
next read's order. It is null for a task with no state. It is the row's own
business's state, so another business's workflow never moves it, and a
caller is shown the positions of only the states their readable rows are in,
never the whole vocabulary. `tests/reads/mp-5-11-board-status-order.test.ts`
holds the order and the three crossings.

Each row also carries `waitReason` (MP-5-11): why the task waits, from the
run lifecycle. It is `needs_approval` while the task has a gate that is
pending, not expired, on a version not superseded, whoever may decide it, and
null otherwise; the Projects board prints "approval" after that group's
heading. `tests/reads/mp-5-11-board-wait-reason.test.ts` holds the reasons
and the three crossings.

Each row also carries `awaitingDecision` (MP-5-12): true when the task waits
at a gate `task.decide` would admit the caller to, asked gate by gate: the
caller's decide grant reaches the task, an escalated gate needs decide across
the business, and four eyes does not refuse them that gate. The decide reach comes from `readableScope` with action
`decide`, and the gates are read only for the rows already served
(`awaitingApproval`, `reads/awaiting.ts`), so a gate on a task the caller
cannot read is never read or counted. The Projects board's Review mode draws these rows and counts
them. `tests/reads/mp-5-12-board-review.test.ts` holds the count and the three
crossings.

Each row also carries `agent` and `myAgents` (Assign to AI), the values
`task.read` sends the same reader for that task: the delegation holding the
task only when it is the reader's own, and the reader's own live delegations
minted for it. They are read only for the rows already served
(`reads/board-agents.ts`), so a delegation on a task the caller cannot read
is never looked at, and another person's is never sent. An agent does not
read the board. `tests/reads/board-agents.test.ts` holds the three crossings.

Each row also carries `comments` (MP-5-8's comment badge, P-22): of the
reader's own open inbox items (INB-1) about that task, `client` counts those
of reason `client_comment` and `mentions` those of reason `mention`, and
`latest` is when the newest of them was raised, null when there are none.
They are counted in one query only over the rows already served
(`reads/board-comments.ts`), with the reader as the recipient, so an item
about a task the caller cannot read is never looked at, and another person's
items are never counted, even on a task both read. Every admitted answer
also carries `owed`: the caller's owed count, INB-1's one permission-checked
count, the number `inbox.count` gives the same caller, which the Review mode
shows (MP-5-12). `tests/reads/board-comments.test.ts` holds the counts and
the three crossings.

Every admitted answer also carries `viewer` (MP-5-12): the caller's own person
id, taken from the session, which the Projects board's viewer preset narrows
to. It is never another person's identifier, and no refusal carries it. The
same suite holds it for a collection reader, a record-scoped reader and
another business's member.

## The operations L2 made possible

Four rows joined the surface when L2's model modules landed, and one came off
the pending list. Each reaches the API and the command line by generation, with
no route written by hand.

| Operation                                  | Route                                        | Body                                                                                                        | Refusals it can answer                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ------------------------------------------ | -------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `task.comment`                             | `/task/comment`                              | `operationId`, `recordId`, `expectedRevision`, `body`, `audience`, `commentType?`, `parentId?`, `mentions?` | `SCOPE_NOT_GRANTED` 403, `FIELD_VALUE_INVALID` 422 (naming `body` when it is absent, blank or holds a NUL or an unpaired surrogate, or `audience`, `comment_type` or `mentions`; naming `parentId` for a parent that is not a live top-level message on this task, or `audience` for a reply outside its message's audience), `AUDIENCE_NOT_PERMITTED` 422 (an external party writing `internal`; the agent prefix writing `client`), `MENTION_NOT_READABLE` 422 (per unreadable mention, named only where its author sees it; none saved), `NOT_FOUND` 404, `VERSION_STALE` 409, `DEPENDENCY_NOT_LANDED` 501 where a business has no comment type |
| `task.edit_comment`, `task.delete_comment` | `/task/edit_comment`, `/task/delete_comment` | `operationId`, `recordId`, `expectedRevision`, `commentId`, `body` and `mentions?` (edit only)              | `SCOPE_NOT_GRANTED` 403 without `task:comment` on the task, or naming `commentId` when the caller did not write it; `NOT_FOUND` 404 for a comment not live on this task; `FIELD_VALUE_INVALID` 422 naming `body` or `mentions`, `MENTION_NOT_READABLE` 422 as `task.comment` (edit only) (MP-4-5)                                                                                                                                                                                                                                                                                                                                                  |
| `preset.plan`                              | `/preset/plan`                               | `recordTypeKey`, `presetKey`, `fields[]`                                                                    | `FIELD_VALUE_INVALID` 422 for an absent or mistyped operand, `SCOPE_NOT_GRANTED` 403, `PRESET_FIELD_UNCLASSIFIED` 422, `PRESET_TYPE_UNKNOWN` 404, `PRESET_FIELD_UNPLACEABLE` 409, `PRESET_FIELD_DUPLICATE` 422, `PRESET_FIELD_INVALID` 422                                                                                                                                                                                                                                                                                                                                                                                                         |
| `settings.set_four_eyes_threshold`         | `/settings/set_four_eyes_threshold`          | `operationId`, `value` (number or `null`), `expectedRevision?`                                              | `SCOPE_NOT_GRANTED` 403 (it asks `spend:decide`), `STEP_UP_REQUIRED` 403, `VERSION_STALE` 409, `FIELD_VALUE_INVALID` 422 (`value`, or an `expectedRevision` that is not a whole number), `NOT_FOUND` 404                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `settings.set_client_sign_off`             | `/settings/set_client_sign_off`              | `operationId`, `value` (boolean), `expectedRevision?`                                                       | `SCOPE_NOT_GRANTED` 403, `VERSION_STALE` 409, `FIELD_VALUE_INVALID` 422 (`value`, or an `expectedRevision` that is not a whole number), `NOT_FOUND` 404                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `settings.set_money_step_up`               | `/settings/set_money_step_up`                | `operationId`, `value` (boolean), `expectedRevision?`                                                       | `SCOPE_NOT_GRANTED` 403, `STEP_UP_REQUIRED` 403 (switching it off), `VERSION_STALE` 409, `FIELD_VALUE_INVALID` 422 (`value`, or an `expectedRevision` that is not a whole number), `NOT_FOUND` 404                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `settings.set_conversation_window`         | `/settings/set_conversation_window`          | `operationId`, `value` (whole days), `expectedRevision?`                                                    | `SCOPE_NOT_GRANTED` 403, `VERSION_STALE` 409, `FIELD_VALUE_INVALID` 422 (`value`, or an `expectedRevision` that is not a whole number), `NOT_FOUND` 404                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `settings.set_retention_window`            | `/settings/set_retention_window`             | `operationId`, `value` (whole days), `expectedRevision?`                                                    | `SCOPE_NOT_GRANTED` 403, `VERSION_STALE` 409, `FIELD_VALUE_INVALID` 422 (`value`, or an `expectedRevision` that is not a whole number), `NOT_FOUND` 404                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |

A settings `value` of any other type, including a string, an object or an
array, is `FIELD_VALUE_INVALID` naming `value` before any write
(`setBusinessSetting`, `commands/settings-write.ts`), so nothing a jsonb column
cannot hold reaches `business_settings`.

`task.comment` writes a comment record beside the task and leaves the task's
own revision alone, so a caller may keep writing against the revision they
hold. The author is the acting actor and the posting time is the server's;
neither is a payload field. `mentions` lists person ids. Each person
mentioned is raised an inbox item in the same transaction (INB-1). If one of
them cannot read the task, or is an outside party named in an `internal`
comment, the whole comment is refused before it saves. A reply also raises one item, of
reason `reply`, for each member of staff who wrote in its thread and can read it
now, less its author and those it mentions (#4056); one who cannot is passed
over, and the answer never says so. A chat message's reply does the same. The register keeps
that refusal naming each person by the identifier as sent, so a replay names
nobody the author may no longer see.

`preset.plan` is declared `kind: 'read'` because it writes nothing, even on
success. It is the one read that does not take the `read` action, which is why
the collection and the action are on the declaration rather than assumed from
the kind.

**The grant `preset/plan` needs is `manage` on the family the request names,
not on `preset`.** A body with `recordTypeKey: "task"` takes `manage` on
`task`; planning a preset into another family takes `manage` on that family.
A caller holding a blanket `manage` on `preset` and nothing else is refused
`SCOPE_NOT_GRANTED` 403, naming the family they are missing. The planner
bounds itself to the owned family, and the route asks the same question in
front of it rather than a wider one, so the two cannot disagree about who may
plan what.

A preset that names one new field key twice is refused `PRESET_FIELD_DUPLICATE`
422 naming the repeated keys, before any action is planned. Two entries
claiming one key cannot both be created, and a plan promising something the
apply cannot do would be worse than a refusal. Nothing is written, as with
every other refusal here and with every success.

A field the definitions table would refuse is `PRESET_FIELD_INVALID` 422
naming its keys: a key outside lowercase letters, digits and underscores, a
blank label, a searchable field that is not text, or an owning operation not
named as `collection.action`, or one that names no write in the command catalogue.
A field whose key is absent or not text is refused the same way, named by its
place in the list (`fields[0]`). A field whose `owningOperations` is sent as
anything but a list of text, `null` included, is refused the same way, named by
its key.

The two settings commands take an optional `expectedRevision`, which migration
`0020_business_settings_revision.sql` made possible. `business_settings` now
carries a revision, and `settings.read` projects it on every setting. A write
naming a revision the row has moved past is refused `VERSION_STALE` 409 with
`names = ['revision=<current>']`, and the stored value is unchanged. It is
optional because a caller who has not read the setting may still set it.
Omitting it is a last-writer-wins write, and naming it is the optimistic check.
An `expectedRevision` that is not a whole number is `FIELD_VALUE_INVALID` 422
naming `expectedRevision`, and nothing is written; `VERSION_STALE` is for a
whole-number revision the row has moved past (`writeBusinessSetting`,
`records/business-settings.ts`).
The applied result carries the `revision` the row is now at, which is the one
the next write names. How the writer locks and moves
the revision, and which tests hold it, is in
[AUTHORITY.md, "Business settings"](AUTHORITY.md#business-settings); the column
itself is in [DATA.md](DATA.md#a-setting-is-checked-against-its-revision).

**`OPERATION_ID_REQUIRED` 422 covers the omitted field too.** `null` and `''`
were always refused; an absent `operationId` was not, because
`RegExp.prototype.test` coerces `undefined` to the string `"undefined"` and the
pattern accepted it. The real `undefined` then reached the driver and the
caller was answered a plain-text 500. The envelope now checks the type before
the pattern, so every way of not sending an operation identity gets the one
answer this table promises.

On the agent prefix the boundary passes `operationId` exactly as the JSON
carried it. The agent envelope asks `typeof` itself (`runAgentCommand`,
`commands/agent-envelope.ts`), so a number, an array, `null` or an absent field
is `OPERATION_ID_REQUIRED` 422 and registers nothing. The refusal still writes
its refused audit row. `tests/api/agent-operation-id.test.ts` holds the HTTP
half, including that the envelope receives the raw value, and
`tests/commands/agent-operation-id.test.ts` the envelope half.

## The operations L4's runtime made possible

Every operation in `COMMAND_SURFACE` is built. The one `DEPENDENCY_NOT_LANDED`
a command answers for a missing part is `task.comment` on a business with no
comment record type.

| Operation       | Route            | Body                                                                                                                                                                                                                                                                                                                   | Refusals it can answer                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| --------------- | ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `task.propose`  | `/task/propose`  | `operationId`, `recordId`, `expectedRevision`, `purpose`, `maximumMinor`, `currency`, `payload`, `step`, `expiresInSeconds?`, `lineageId?`                                                                                                                                                                             | `SCOPE_NOT_GRANTED` 403, `PROPOSAL_SCOPE_EXCEEDED` 422 (also a `currency` other than the task's cap's, which is its envelope's cap or else the business cap, or a ceiling past the cap's remaining room, or past the task's open envelope's remaining room, each less what superseding the live versions gives back: a settled model call's spend stays committed, and a marked hold or one with a call still open gives back nothing), `GATE_NOT_FOUND` 404, `LINEAGE_TERMINAL` 409, `LINEAGE_NOT_ON_TASK` 409, `CHANGE_ROUNDS_EXHAUSTED` 409, `VERSION_STALE` 409, `NOT_FOUND` 404 (also a trashed task, in the same bytes as a missing one, before the handler's operand checks and the revision), `FIELD_VALUE_INVALID` 422 (naming `purpose` when absent, not a string or out of shape; `currency` when absent, not a string or empty; `payload` when not a JSON object; `step`; `expiresInSeconds`; `lineageId` when neither a string nor `null`) |
| `task.decide`   | `/task/decide`   | `operationId`, `gateId`, `versionId`, `decision` (`approve`, `reject`, `request_changes`, or `escalate` at the revision bound), `note`, `recipientPersonId` (escalate's only: a holder of `decide` at business scope, not the assignee; the gate stays open and from then on only a business-scope decider decides it) | `NOT_FOUND` 404, `TRANSITION_NOT_PERMITTED` 409 (escalate before the bound), `SCOPE_NOT_GRANTED` 403 naming `recipientPersonId` (a recipient outside the escalation role), `GATE_ALREADY_DECIDED` 409, `GATE_EXPIRED` 410, `PROPOSAL_SUPERSEDED` 409, `EVIDENCE_MISMATCH` 409, `LINEAGE_TERMINAL` 409, `BUDGET_UNAVAILABLE` 409, `BUDGET_EXHAUSTED` 402, `CAP_BINDING_MISMATCH` 409, `CLIENT_SIGNOFF_REQUIRED` 409 (approving a reviewed output while the business requires the client's sign-off, AW-08; nothing written), `SCOPE_NOT_GRANTED` 403, `FIELD_VALUE_INVALID` 422 naming `gateId` or `versionId` when it is absent or not a string, `recipientPersonId` when escalate lacks one or another decision carries one, or `note` when the note is not a string or carries a NUL or an unpaired surrogate                                                                                                                                         |
| `task.pickup`   | `/task/pickup`   | `operationId`, `reservationId`, `leaseSeconds?`                                                                                                                                                                                                                                                                        | `RESERVATION_NOT_CLAIMABLE` 409, `LEASE_HELD` 409, `BUDGET_UNAVAILABLE` 409 (a hold its spend used whole: the run stops at its budget and asks the person), `SCOPE_NOT_GRANTED` 403 (person), `DELEGATION_ALREADY_LIVE` 409 (agent; also while it has an open launch on the task and picks up outside it), `DELEGATION_REVOKED` 403 (agent whose launch on the task was revoked, with no later launch or approval), `DELEGATION_WIDENS` 403, `DEPENDENCY_NOT_LANDED` 501 (agent, no delegation key), `FIELD_VALUE_INVALID` 422, `COMMAND_BODY_INVALID` 400 (person)                                                                                                                                                                                                                                                                                                                                                                                     |
| `task.handback` | `/task/handback` | `operationId`, `leaseId`, `fence`, `outcome`, `report?`, `actualMinor?`, `successor?`                                                                                                                                                                                                                                  | `LEASE_NOT_OWNED` 403, `LEASE_EXPIRED` 410, `SUCCESSOR_OUT_OF_BOUNDS` 409, `ACTUAL_EXPENDITURE_UNSUPPORTED` 422, `FIELD_VALUE_INVALID` 422 (also naming `report` or `successor.<key>` when it holds a NUL or an unpaired surrogate, on both prefixes)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `task.queue`    | `/task/queue`    | nothing; it is a read                                                                                                                                                                                                                                                                                                  | `SCOPE_NOT_GRANTED` 403                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |

**A trashed task's work is not handed out.** `task.queue` leaves it out, and
`task.pickup` of its reservation answers exactly as an unknown reservation
does: `RESERVATION_NOT_CLAIMABLE` 409 with the same two fixed sentences, and no
lease is written (`queue` and `pickup`, `core-runtime/src/pickup.ts`).
Restoring the task brings the work back.
`tests/runtime/trashed-task-work-and-notes.test.ts` holds it.

**The agent's output takes its own review round (AW-09).** A handback's
successor is a version like any other: `task.decide` on its gate, two rounds
of `request_changes`, the third `CHANGE_ROUNDS_EXHAUSTED` 409 with approve,
reject or escalate on offer, and the gate left open. A person decides it,
never the agent: on the agent prefix `task.decide` is
`DELEGATION_EXCLUDES_DECISION` 403, the agent's own login on the person
prefix resolves to no person, and the runtime refuses any deciding actor that
is not the person's own (`DELEGATION_EXCLUDES_DECISION`, RUNTIME.md). The
review page itself is visual: the command line hands off to it with
`review.view` (CLI.md, "Visual operations").

**Alerts (T2h).** A run's transition into settled, failed or cancelled, or
into a wait only a person can end, raises one alert on its task in the same
transaction: T2d's settlement (`settled`, `failed`, or `awaiting_person` with
`liability_unknown` when the cost is above the hold), a hand-back (`settled`,
`failed`, or `awaiting_person` with `needs_approval` for a successor or
`quarantined` for a kept hold) and `task.cancel` (`cancelled`). Progress
raises none. `task.read` carries a task's `alerts`, newest first, to the team
only, and `task.queue` carries every live task's beside the queue, to the team
only; an agent's queue carries none. Nothing delivers them. Each is
`{ id, taskId, kind, waitingReason, causeId, raisedAt }`, one per cause and
kind (`migrations/0036_alerts.sql`). `tests/runtime/t2h-alerts.test.ts` holds it.

**The execution graph (AW-06).** `task.execution` carries `graph` beside its
runs and page of events: `{ plan, planRecordId, planRunId, steps,
sourceRevision, complete, nodes }`, one node per run, `{ nodeId, condition,
planned, observed }`. The planned layer is the structured plan record the plan
decision bound (AW-04), and only that one (`core-runtime/src/plan-binding.ts`):
its decision approves its own gate, its gate is its run's, it was written in
the decision's transaction, and the digests of its words and record recompute
to the row's. A record failing any of these is never projected, however new or
well formed; the newest that holds is the plan, and with none `plan` is
`unbound`, `steps` empty and every `planned` null. With one, `plan` is `bound`,
`steps` lists the plan's `{ key, title, after, runIds }`, and a run proposed
under a step (`step.planStep`, below) has `planned: { key, title }`. A run
naming no step, or a key the bound plan lacks, has the condition `unplanned`
(its observed layer unchanged); the plan's own run and its lineage are the
plan, not work outside it. The observed layer is the run's own record, read in the same
statement as the events and never from the page, so a cursor never changes a
condition: `not_started`; `in_progress` with `attemptId` and `whoseMove`
(`{ kind: 'agent' | 'person', actorId }`, the lease's holder, or null actor
when anyone with the grant may move: a pickup after a drop, a budget answer);
`settled` with `outcome` (the attempt's, `cancelled`, `refused` for a rejected
gate, `expired`); `superseded` for a version replaced on its lineage; and
`unrecognised`, with the raw `runState`, for a state the projection does not
know. Silence is not a verdict: a run with no progress after its claim stays in
progress, and past its lease's expiry with no drop its `lease.state` is
`lapsed`; a drop, once recorded, shows with its `fault`. `heldMinor` and
`spentMinor` are null when nothing is held or spent, never 0, with the
version's `currency`. `effectObserved` is true only for an attempt observed or
settled: a dispatch marker (a staged intent) is not an effect. The projection
takes facts the grant-checked read already fetched and computes no authority:
every reader who may see the task gets the same bytes, and the graph is frozen
(`reads/execution-graph.ts`). Malformed facts throw before projection, so the
read answers unavailable, never an empty graph.
`tests/runtime/aw-06-observed-layer.test.ts` and
`tests/runtime/aw-06-isolation.test.ts` hold it.
Each node also carries `helpers` (AW-11, `reads/execution-helpers.ts`): the
helper agents the run's work was handed to, under any of its leases, so a
replacement parent's new helper sits beside the old one. Each is
`{ childDelegationId, helperActorId, state, outcome, refusal, fault, spentMinor, steps }`:
`working`, `handed_back` with its outcome and named refusal, or `dropped` with
the fault (`DELEGATION_EXPIRED` first, then `DELEGATION_REVOKED` or
`DELEGATION_NARROWED`), by the rule the parent's merged result uses. `steps` are
the helper's own model calls on the parent's lease,
`{ callId, operation, state, reservedMinor, spentMinor, planned, unplanned }`,
found by the caller's delegation the broker records (`0104`); they spend the
parent's one reservation, so the node's `heldMinor` and `spentMinor` already
carry them. A call carries no plan key, so each step takes its run's
placement: `planned` is the node's, and `unplanned` is true exactly when the
node reads `unplanned` (`tests/reads/aw-11-child-placement.test.ts`).
`tests/broker/aw-11-child-graph.test.ts` and its isolation suite hold it.
Each node also carries `definition` (AW-04, `reads/execution-definition.ts`):
the instruction file the run was pinned to and every file it read, or `null`
for a run with no pin. It is
`{ kind, path, versionId, digest, size, manifestDigest, reads, readSet }`:
`kind` is `bootstrap_file` (with its `path`) or `definition_version` (with its
`versionId`), `digest` and `size` are the file's identity, and
`manifestDigest` is the accept-time manifest's. `reads` is the read ledger in
read order, `{ sequence, entry, path, digest, size }`, each row written by the
read itself; `readSet` is the path-sorted set digest over them and their
distinct count (`setDigest`). The command line prints the same answer
(`tests/cli/aw-04-pin-ledger-cli.test.ts`).
A drop raises no alert (T3e2): `task.queue` carries the team's `outages`
beside the alerts, newest first, each
`{ id, cause, fault, openedAt, lastDropAt, closedAt, contentDigest, runs: [{ taskId, runId, attemptId, reactivated }] }`,
one report per outage per business; a reader outside the team gets none, and
the task page draws the report naming its task (`tests/runtime/t3e2-outage.test.ts`).
One cause is not a drop (AW-04): `audit_copy_missing`, fault `ours`, is a
pinned read's audit copy the store could not keep. The read went through; the
row is one per business and `contentDigest` (null on a drop's report), lists no
runs and stays open, a later miss moving `lastDropAt`
(`tests/runtime/aw-04-missing-audit-copy.test.ts`).

`task.propose` answers `FIELD_VALUE_INVALID` 422 for the two shapes its columns
constrain, before the write rather than at it: a `purpose` outside
`^[a-z][a-z0-9_]{0,62}$` names `purpose`, and a `step` that is not
`{ kind, payload }` with a non-empty `kind` and an object `payload` names
`step`. `step.planStep` is optional (AW-06, ORCH41 decision (a)): a step key of
the task's bound plan record, checked under the task lock; a key the plan
lacks, a key on a task with no bound plan, or a `planStep` that is not a
string is `FIELD_VALUE_INVALID` naming `step`, and nothing is written. The key
is stored on the run's step (`0105`) and shown in the evidence pack the
approver signs. Both used to reach the database and arrive as `SERVICE_UNAVAILABLE`
503, which tells a caller their server is broken when their request was.

`task.propose` writes a proposal beside the task and leaves the task's own
revision alone, so a caller may keep writing against the revision they hold.
The proposer, the subjects and the expiry instant are the server's. A body
naming an absolute `expiresAt` could raise a gate nobody can decide or hold a
ceiling open for a decade, and a duration the server adds to its own clock can
do neither. `expiresInSeconds` is a whole number from 1 to 604800, a maximum of
seven days (owner decision, 23 Sep 2026). Leaving it out takes seven days.
604801, zero or a fraction is `FIELD_VALUE_INVALID` 422 naming
`expiresInSeconds` and the maximum, and it writes nothing but its refused
audit row (`tests/api/expiry-bound.test.ts`). Existing gates are not
rewritten.

`task.propose` with a `lineageId` that is not in the caller's business answers
`GATE_NOT_FOUND` 404 with a constant reason, so a foreign id and a fabricated
id get identical bytes (`proposeUnderLocks`, `core-runtime/src/propose.ts`).

`task.decide` names the exact version it is deciding. It is compared under
the locks and never trusted, so a decision made from a page that has gone stale
is `PROPOSAL_SUPERSEDED` rather than a decision about something the decider never
read. The refusal names the gate and the version it carries, never the version
presented, so a foreign and a fabricated `versionId` on the caller's own gate
answer the same bytes. The signing key and the budget cap are not in the body.
The key comes from the deployment's environment and the cap is the business's
own, read rather than created, because a command that created the ceiling it
then spent against could never be refused `BUDGET_EXHAUSTED`.

A gate not visible in the caller's business, foreign or fabricated, answers
`NOT_FOUND` 404 with a constant body that carries no id, and the refusal is
audited in the caller's business (`GATE_NOT_VISIBLE` in `decideOnGate`,
`commands/tasks-decide.ts`). A gate on a trashed task answers in the same
bytes, including a trash that commits while the decision waits on its locks
(`decide`, `core-runtime/src/decide.ts`). `GATE_NOT_FOUND` is no longer a `task.decide`
answer, because the handler translates the runtime's code before answering.

Three of those codes arrived with lane L4-RUNTIME-FIX and are registered here
with the statuses the runtime suggests. `LINEAGE_NOT_ON_TASK` 409 is
`task.propose` naming a `lineageId` that belongs to a different task in the
same business. The caller may hold it legitimately, and it is still not this
task's. `CAP_BINDING_MISMATCH` 409 is a decision whose version is in a currency
the task's open envelope was not opened in. It is decide's second barrier, and
no command reaches it. The cap half is not reachable, because every decision on
a business reads the same cap. Nor is the currency half: `task.propose` checks
the currency against the task's cap before the first write and refuses another
one `PROPOSAL_SCOPE_EXCEEDED` 422 (`refuseBeyondBudget`,
`core-runtime/src/propose.ts`), so no version in another currency reaches a
decision. `ACTUAL_EXPENDITURE_UNSUPPORTED` 422 is below.

`task.handback` takes `actualMinor` only so that sending one is an answer
rather than a silence. Nothing in this head dispatches, so no number here can
be honest, and any non-null value is `ACTUAL_EXPENDITURE_UNSUPPORTED` 422
naming the key; `null` and leaving it out are the same request. Its result
carries `reportId`, the identity of the durable handback report, because a
report nobody can name is a report nobody can read.

`task.handback` takes an optional `successor`, which is how a worker that
has finished one piece of work proposes the next without a person having to open
the task again. Its caller-supplied half is `{ purpose, maximumMinor, currency,
payload, step: { kind, payload }, expiresInSeconds? }`. `expiresInSeconds` is
the same duration `task.propose` takes, read through the same `expiryFrom`, with
a maximum of seven days (owner decision, 23 Sep 2026). Leaving it out takes
seven days. Over the maximum is `FIELD_VALUE_INVALID` 422 naming
`successor.expiresInSeconds`, and it settles nothing. An absolute
`successor.expiresAt` is refused by name. `proposedByActorId` is not a body
field. It is the agent actor of the session. A caller who sends it, under either
spelling, is refused `FIELD_NOT_WRITABLE` naming `successor.proposedByActorId`,
on both entries, with the fix "The successor is recorded as proposed by the
actor of your session, …" (`successor.ts`).
The audit row keeps the attempt as with every other system-owned field (the
field's name alone for a client-data command), and the response never holds the
value. The result carries four handles,
`successorVersionId`, `successorGateId`, `successorRunId` and `successorStepId`,
all four null together when no successor was asked for.

The settlement and the successor commit together or not at all. A handback
that opens a successor is one transaction, so a reader that sees the report sees
the pending gate, and a fault in either takes both with it.
`SUCCESSOR_OUT_OF_BOUNDS` 409 is the exception that settles nothing. The
lease is still live and the hold still held, so the caller may retry with a
successor that fits, or hand back without one. That is the opposite of the two
stale-fence refusals below, which do write their retained report. The runtime
side of the successor and the tests that hold it are in
[RUNTIME.md, "The successor is part of the settlement"](RUNTIME.md#the-successor-is-part-of-the-settlement).

**A handback refusal can commit.** `LEASE_NOT_OWNED` and `LEASE_EXPIRED`
on `task.handback` are answered _after_ the runtime has written an append-only
`handback_reports` row with `disposition = 'retained'`. A stale holder's work
was still done, and the refusal and the retained report are one fact.
Every other refusal rolls its handler's savepoint back; these two release it,
and the handler says which it is rather than a list of codes held somewhere
else. `ACTUAL_EXPENDITURE_UNSUPPORTED` is deliberately not one of them. It is
refused before the first write, so there is nothing to keep.

On the agent prefix a handback refused `DELEGATION_NOT_LIVE` or
`DELEGATION_NARROWED` also keeps one `retained` row naming that code. The
credential must name a delegation of this business and this agent, and the
lease and fence must be exactly that delegation's. For `DELEGATION_NOT_LIVE`
the delegation is this agent's own ended one. A narrowed agent's report is kept
in two cases. Its delegation was revoked for `authority_lost` (R-B), or its
delegation is still live and the delegating person's write grant covering the
handback's task has since expired or otherwise lapsed. In the second case the
credential must still resolve live for this business and agent, and the
authority check on the presented lease's own task must answer
`DELEGATION_NARROWED` (`retainLateHandback` and `narrowedOnLease`,
`commands/agent-late-handback.ts`; `resolveNarrowedDelegation`,
`authority/delegations.ts`). Nothing is revoked and the delegation stays live.
In every case the answer is unchanged and nothing else is written
([RUNTIME.md, "Why the lease is fenced"](RUNTIME.md#why-the-lease-is-fenced)).
`tests/runtime/historical-handback-intake.test.ts` holds the paths.

This intake never keeps a handback that claims spend. The agent entry refuses
a non-null `actualMinor` among its operands (`parseOperands`,
`commands/agent-operations.ts`), before authority is read, so the call answers
`ACTUAL_EXPENDITURE_UNSUPPORTED` 422 and never reaches `retainLateHandback`.
The three `actualMinor 1` cases in the same test file, one for each path
above, prove it: 422, no retained row, one refused audit row. Each then sends
`actualMinor: null` and gets the path's own refusal with the report retained.

**An expired lease is recovered by a new pickup.** A `task.pickup` of a
reservation whose lease has expired succeeds into a fresh hold with a new
`reservationId` and `attemptId`, and the projection shows the abandoned hold
beside the fresh one. The pickup settles the agent's expired delegation for
that purpose in the same transaction before it mints the new one
(`mintDelegation`, `authority/delegations.ts`), so the old credential answers
`DELEGATION_NOT_LIVE`. `tests/api/task-runtime-routes.test.ts` holds it as a
plain positive case, in "recovers an expired lease into a fresh hold with new
identifiers".

**A person picks up, renews and hands back as themselves.** On the person prefix
`task.pickup`, `task.heartbeat` and `task.handback` are served on a lease that
carries no delegation. The holder is the session's own actor, the authority is
the session's own live grants, re-read under the claim's locks, and no
credential is minted (the `task.pickup`, `task.heartbeat` and `task.handback`
cases of `handleCommand`, `commands/handlers.ts`, which call `pickupAsPerson` in
`commands/tasks-pickup.ts`, `heartbeatOwnLease` in `commands/tasks-lease.ts` and
`handbackOwnLease` in `commands/tasks-handback.ts`). The agent does the same on
its own entry point, below, with the delegation its pickup minted. Neither
reaches the other's lease. A person's `reservationId` that is not a string is
`COMMAND_BODY_INVALID` 400, and a person's handback of a lease that is not
theirs is `LEASE_NOT_OWNED` 403. `tests/runtime/person-work-http.test.ts` holds
the person path.

**The pickup answer** carries, for both principals, `claimant` (`person` or
`agent`), `leaseId`, `fence`, `reservationId`, `attemptId`, `taskId`, `runId`,
`versionId`, `expiresAt`, `declaredIncompleteness`, `holderActorId`,
`authorisedByPersonId`, `brief { taskId, purpose }`,
`expectedVersions { versionId, taskRevision }`,
`budgetEnvelope { envelopeId, currency, heldMinor }`, `permittedOperations`
and `excludedOperations`, each exclusion with its reason, and `handbackShape`.
Only the agent's answer adds `delegationId`, `credential` and `purposeScope`; a
person's carries none of them and no placeholder
(`pickupDetail`, `commands/tasks-pickup.ts`).

**`handbackShape`** (TRANSACTION-CONTRACT line 64, root ruling 6) says how to
hand this lease back and grants nothing. Its operands are keyed by the owning
`task.handback` contract, `HandbackFields` (`HANDBACK_OPERANDS`,
`commands/pickup-handback-shape.ts`), so an operand added, dropped or made
optional there does not compile until the descriptor follows. `required` is
`leaseId`, `fence` and `outcome`, and `optional` is `report`, `actualMinor`
(null only) and `successor`. `operationIdentity` is the envelope's `operationId`
and its replay rule; `lease` repeats this pickup's `leaseId` and `fence`;
`outcomes` is `completed`, `failed` or `dropped` (T3e1: a drop names
`report.dropCause`, `provider_unavailable` or `connection_lost`, asks for no
successor, and the same work is reserved again; anything else is
`FIELD_VALUE_INVALID` on `report`, and `conditions.dropped` says so in the
answer, naming the required `report.dropCause`, its two causes and the
excluded `successor`). `credential` names where the claimant's
credential travels, never the credential itself. That is the
`x-agent-delegation` header for an agent and the person's own bearer for a
person. `versionBinding` has no operand. The lease is bound to `versionId`, and the handback refuses `LEASE_NOT_OWNED`, keeping the
report, when that version was superseded or its lineage is no longer live
(`handback`, `core-runtime/src/handback.ts`). `task.handback` takes no
`expectedVersions` and no record revision; `expectedVersions.taskRevision` is
the task as read at pickup. `tests/pickup/agent-pickup-payload.test.ts`
asserts the answer field by field against the rows it names, for both
principals. `authorisedByPersonId` is read from the approving decision, never
from the body.

**`RESERVATION_NOT_CLAIMABLE` 409 is one answer** for a reservation that does
not exist, one with no approval behind it and one another live lease holds.
The holding lease is never named (`claim`, `commands/tasks-pickup.ts`;
`NOT_CLAIMABLE_REASON` in `pickup`, `core-runtime/src/pickup.ts`).

**A malformed reservation or lease id answers as a fabricated one, on both
prefixes.** A `reservationId` or `leaseId` that is not a uuid, `""` and
`"not-a-uuid"` included, names nothing. `task.pickup` answers
`RESERVATION_NOT_CLAIMABLE` 409, and `task.heartbeat` and `task.handback` answer
`LEASE_NOT_OWNED` 403, in the same bytes as a well-formed id that names nothing
(root ruling 2). The refusal is audited in the caller's business and nothing is
written. The check is one shape test, `isIdentifier` (`commands/operands.ts`,
which delegates to `isUuid` in `tenancy/ids.ts`, as `isBusinessId` does),
called where both claimants meet: `claim` in `commands/tasks-pickup.ts`,
`renewLease` in `commands/tasks-lease.ts` and `settle` in
`commands/tasks-handback.ts`. The agent envelope's lease lookup checks the same
shape with the same `isUuid` (in `namedTaskId`, `commands/agent-authority.ts`).
A malformed id never reaches a uuid parameter, so it is never `SERVICE_UNAVAILABLE` 503, which TC:11 keeps
for real faults. Both prefixes refuse a `reservationId` that is not a string,
`COMMAND_BODY_INVALID` 400 (below). `tests/api/id-operand-shape.test.ts` holds
it.

**On the agent prefix each operand is read by its JSON type before any
authority.** A `reservationId` that is not a string is `COMMAND_BODY_INVALID`
400, an `outcome` that is not a string or a `fence` that is not a number is
`FIELD_VALUE_INVALID` 422, and nothing is claimed, settled or retained
(`pickupOperands` and `handbackOperands`, `commands/agent-operands.ts`).
`tests/runtime/agent-operand-types.test.ts` holds it.

**A payload naming a fact the server owns is refused** `FIELD_NOT_WRITABLE`
422, naming the keys, with nothing written (D06). `business_id`, `actor_id`,
`person_id`, `created_at`, `updated_at`, `revision`, `source`, `author` and
their camel-case spellings are all derived by the server, and the check is in
`prepareCommand`, which every command goes through. The response never holds
the attempted values. The audit event keeps them only for a `made-up-safe` command. Reads,
client-data and invitation commands keep the field names alone, as
`{ keys: [...] }`, since a value sent to it may be a client's own text.

New audit `payload_digest` values use HMAC-SHA256 under a separate audit subkey
of the server-held delegation keyring. The fingerprint binds the business,
actor, command and request digest, so an audit reader cannot confirm a guessed
email or name by hashing a candidate body. Every writer uses this boundary,
including reads, refusals and background work. The writer accepts only the
keyring handed over by the composition root; it never reads or creates a key
file. Without a key, successful and replayed writes fail before audit insertion;
refused or failed attempts retain a value-free zero digest.
The standalone access-endings loop has a refusal-only audit path for a login
held elsewhere. It holds no audit keyring and deliberately stores that zero
digest while retaining the command, actor, login subject and refusal code.

The operation register keeps its existing replay fingerprint. Audit readers and
chain verification need no key and accept both old and new rows. Historical
rows are unchanged. The operation register and historical digests still permit
dictionary guesses by table or backup readers, tracked in #3073.

A text field value holding a NUL or an unpaired surrogate, and a json field
value holding either in any string or key, is refused `FIELD_VALUE_INVALID`
422 naming the field as `key=type`: every field value lands in `records.data`,
which is jsonb and cannot hold them (`fits` and `refuseWrongValueType`,
`commands/values.ts`).

A `timestamptz` value must be a real calendar date from year 1, with an hour to
23 or exactly 24:00:00, a minute and a second to 59, and a zone offset within
15:59 either way. Anything else, a leap second included, is
`FIELD_VALUE_INVALID` 422 naming the field as `key=timestamptz` (`isTimestamp`,
`commands/values.ts`).

A NUL or an unpaired surrogate in an attempted key or value is stored as its
JSON escape text (`\u0000`), because a jsonb string cannot hold it
(`storable`, `commands/audit.ts`, called by `writeAuditEvent`). The payload
digest covers the value as received. On both prefixes, a refusal name that
echoes a caller key holding such a code unit is registered as its JSON escape
text (`storable`, called by `registerAttempt` in `commands/register-store.ts`).
Both prefixes answer it in that form the first time and on replay, so the bytes
match (`settle` in `commands/envelope.ts`, which both prefixes call).

## The support controls

The contract ledger requires revocation, cancellation with an authorised
restart, and the lease heartbeat through owning production interfaces, as
declared operations. These five rows are on `COMMAND_SURFACE`, so the person
prefix, the agent prefix and the command line route them with no hand list, and
`tests/acceptance/surface-inventory.test.ts` enumerates them with every other
row. Routed is not the same as served. Revocation, cancellation and restart are
served on the person prefix and the command line, and the agent prefix refuses
them `DELEGATION_EXCLUDES_OPERATION`. The heartbeat is served on both prefixes,
each for its own kind of lease: an agent's under the delegation its pickup
minted, and a person's own delegation-free lease under their current grants.
None is a new actor power. Each asks for authority the caller already holds.

| Operation           | Route                | Body                                                                                                                                                                                                      | Authority                                                                                                                                                                                        | Refusals it can answer                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ------------------- | -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `grant.revoke`      | `/grant/revoke`      | `operationId`, `grantId`                                                                                                                                                                                  | `manage` on tasks, asked at the revoked grant's own scope, then its pair at a covering scope plus collection `manage`, or business-wide `access:manage` if no collection manage key is grantable | `SCOPE_NOT_GRANTED` 403, `NOT_FOUND` 404, `TRANSITION_NOT_PERMITTED` 409 (already revoked), `COMMAND_BODY_INVALID` 400 (also naming a `delegationId` sent beside the `grantId`)                                                                                                                                                                                                                                                                                                                                           |
| `delegation.revoke` | `/delegation/revoke` | `operationId`, `delegationId`                                                                                                                                                                             | `task:manage` at purpose scope, then management and every effective action at its reach (Docs: business); a collection without a grantable `manage` key requires business-wide `access:manage`   | `SCOPE_NOT_GRANTED` 403, `NOT_FOUND` 404, `DELEGATION_NOT_LIVE` 401 (already revoked, settled or expired), `COMMAND_BODY_INVALID` 400 (also naming a `grantId` sent beside the `delegationId`)                                                                                                                                                                                                                                                                                                                            |
| `task.cancel`       | `/task/cancel`       | `operationId`, `recordId`, `lineageId`, `reason`                                                                                                                                                          | `decide` on the task named in `recordId` (T3a; never an agent), asked again with the grants held, and `write` under the runtime's locks; a record-scoped grant is enough                         | `SCOPE_NOT_GRANTED` 403, `NOT_FOUND` 404, `LINEAGE_NOT_ON_TASK` 409, `LINEAGE_TERMINAL` 409, `FIELD_VALUE_INVALID` 422 (naming `reason` when it is absent, blank, longer than 500 characters or holds a NUL or an unpaired surrogate), `COMMAND_BODY_INVALID` 400                                                                                                                                                                                                                                                         |
| `task.restart`      | `/task/restart`      | `operationId`, `recordId`, `lineageId`, `expiresInSeconds?`                                                                                                                                               | `decide` on the task named in `recordId` (T3a; never an agent), plus `propose`'s own read and write checks; closes the task's open envelope, so the next approval opens a new one                | `SCOPE_NOT_GRANTED` 403, `NOT_FOUND` 404, `LINEAGE_NOT_ON_TASK` 409, `TRANSITION_NOT_PERMITTED` 409 (live, completed or already restarted), `FIELD_VALUE_INVALID` 422, `PROPOSAL_SCOPE_EXCEEDED` 422 (the restarted lineage's last `currency` other than the task's cap's, which is its open envelope's cap or else the business cap, or its last ceiling past the cap's remaining room; a restart draws on a new envelope, so the old one's room does not bind it, and it supersedes no version, so no hold is released) |
| `task.heartbeat`    | `/task/heartbeat`    | `operationId`, `leaseId`, `fence`, `leaseSeconds?`, `providerStarting?` (T3e1: `true` records the provider start on the lease's marked attempt, else `TRANSITION_NOT_PERMITTED` 409 with nothing written) | the lease's holder: an agent presenting the delegation minted with it, or a person on their own delegation-free lease under current `write`                                                      | `DELEGATION_NOT_LIVE` 401 (agent), `LEASE_NOT_OWNED` 403, `LEASE_EXPIRED` 410, `FIELD_VALUE_INVALID` 422                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `task.check`        | `/task/check`        | `operationId`, `leaseId`, `fence`, `name`, `outcome`, `note?`                                                                                                                                             | the lease's holder, as `task.heartbeat`: the row names that holder as the actor that performed the check, and the run and version the lease works (MP-6-1)                                       | `DELEGATION_NOT_LIVE` 401 (agent), `LEASE_NOT_OWNED` 403, `LEASE_EXPIRED` 410, `FIELD_VALUE_INVALID` 422 (name 1 to 120 characters, outcome `passed`, `failed` or `inconclusive`, note up to 500)                                                                                                                                                                                                                                                                                                                         |

What each one does:

- **Revocation** writes `revoked_at` on the row, and the envelope's applied
  audit row names the revoked row's id as its subject. In the same transaction
  it releases the leases of work that lost its authority, an agent's or a
  person's own, and classifies their holds (`classifyAuthorityLoss`, called from
  `revokeGrantAsManager` and `revokeDelegationAsManager` in
  `commands/authority-controls.ts`; the runtime side is in
  [RUNTIME.md](RUNTIME.md)). Both answer with `detail.classifiedHolds`, the ids
  of the reservations the revocation classified, and nothing about whose they
  were (`classifiedHolds`, `authority-controls.ts`). The envelope asks `manage`
  at the revoked row's own scope (`SCOPE_OF.target` and `TARGET_LOOKUPS`,
  `commands/prepare.ts`), so `SCOPE_NOT_GRANTED` is also the answer for a
  manager whose `manage` does not cover that scope, as well as for one outside
  the ceiling (`withinCeiling` and
  `OUTSIDE_CEILING`, `authority-controls.ts`). Each revoke reads only its own
  id: a body that also carries the other's id is `COMMAND_BODY_INVALID` 400
  naming it, before authority (`refuseOtherTarget`, `commands/prepare.ts`).
  Nothing is cached, so the next
  call on the same session re-evaluates and is refused. A read admitted before
  the revocation finishes in its own transaction. This is I10's endpoint half,
  in `tests/api/controls-revoke.test.ts` and the role-case matrix's case (f).
- **Cancellation** reaches `cancelAndClassify`. The lineage becomes
  `cancelled` with the reason as its terminal reason, the live lease is
  released, and the lineage's holds are classified. The canceller's decide on
  the task is held and checked again under the runtime locks, so a revocation
  that commits first makes the cancel `SCOPE_NOT_GRANTED` 403 with nothing
  written (`cancelAndClassify`, `core-runtime/src/recovery.ts`). The answer is
  `{ lineageId, state: 'cancelled', reservations: [{ reservationId, state, released }] }`.
  A pickup afterwards is `RESERVATION_NOT_CLAIMABLE` 409, and the refusal is
  audited. A new version in the lineage is `LINEAGE_TERMINAL`. Cancellation
  reaches a lineage on a trashed task, so a trashed task's approved hold can
  still be released. `task.restart` and `task.propose` on a trashed task
  answer `NOT_FOUND` (`lineageOnTask`, `commands/tasks-controls.ts`;
  `proposeOnTask`, `commands/tasks-propose.ts`).
- **Restart** takes no proposal of its own. It proposes the terminal lineage's
  last version again under a new lineage whose `restarts_lineage_id` names the
  old one. The answer is `{ lineageId, restartsLineageId, versionId, version: 1, gateId, payloadDigest }`.
  The new gate is pending, with no decision and no hold, and the old lineage,
  lease and hold are never reopened or reused (G05). A terminal lineage is
  restarted once. `expiresInSeconds` has the same bound as `task.propose`:
  maximum seven days (owner decision, 23 Sep 2026).
- **Heartbeat** moves the lease's expiry, and on an agent's lease its
  delegation's, to now plus `leaseSeconds` (1 to 3600, default 900). It is
  capped at 8 hours after the pickup (`MAXIMUM_LEASE_LIFETIME_SECONDS`,
  `core-runtime/src/heartbeat.ts`, a lane constant) and never shortens a lease:
  past the cap a beat is applied and leaves `expires_at` where it was. A stale
  fence or someone else's lease is `LEASE_NOT_OWNED`. A settled, revoked or
  expired delegation is `DELEGATION_NOT_LIVE`, and a lease past its instant is
  not revived. No timer runs. Bounded unstarted recovery stays with the owning
  operations' classifier ([RUNTIME.md](RUNTIME.md)). Both bounds are open items
  below.

## A person's conversation with the agent

AW-03. A conversation is minted by its first message, so opening the drawer
and closing it without sending anything writes no row. It is its owner's
alone, and its address (`/agent/<id>`) keeps answering after the body purges.

| Operation              | Route                   | Body                                                                                                                             | Authority                                                                                                                                                                               | Refusals                                                                                                                                                     |
| ---------------------- | ----------------------- | -------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `conversation.start`   | `/conversation/start`   | `operationId`, `body`, `title?`, `subject?`, `scope?` (`{"kind":"task","id":<task>}`), `model?` (an offered model's id, CS-7.30) | `conversation:write`; a cited task must be one the caller may read                                                                                                                      | `SCOPE_NOT_GRANTED` 403, `NOT_FOUND` 404 (scope), `FIELD_VALUE_INVALID` 422 (body 1 to 20000, title up to 120, subject up to 200; model not offered)         |
| `conversation.message` | `/conversation/message` | `operationId`, `conversationId`, `body`                                                                                          | `conversation:write`, and the caller is the owner: anyone else is `SCOPE_NOT_GRANTED` whatever they hold                                                                                | `SCOPE_NOT_GRANTED` 403, `NOT_FOUND` 404, `TRANSITION_NOT_PERMITTED` (body purged), `FIELD_VALUE_INVALID` 422                                                |
| `conversation.read`    | `/conversation/read`    | `conversationId`                                                                                                                 | the owner while they hold `conversation:write`; anyone else needs `conversation:read` (the read-any grant, held by nobody on install) covering the conversation's scope; a client never | `NOT_FOUND` 404 (another business, a made-up id, any client), `SCOPE_NOT_GRANTED` 403 with the reason and nothing of the conversation, `FIELD_VALUE_INVALID` |

MP-7-11 adds the assistant panel's tab row, under the same rule
(`commands/conversation-tabs.ts`, `listConversations` in `reads/conversation.ts`):

| Operation                | Route                     | Body                                                                                        | Authority                                                                                                             | Refusals                                                                                                                               |
| ------------------------ | ------------------------- | ------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `conversation.list`      | `/conversation/list`      | nothing                                                                                     | `conversation:write`; the caller's own conversations only, newest activity first, at most 50, whatever else they hold | `SCOPE_NOT_GRANTED` 403 (no `conversation:write`, or no membership)                                                                    |
| `conversation.allowance` | `/conversation/allowance` | `conversationId?` (absent or `null`: the empty drawer)                                      | the team (owner, administrator, member) holding `conversation:write`; a named conversation is the caller's own        | `SCOPE_NOT_GRANTED` 403 (not the team, or no `conversation:write`), `NOT_FOUND` 404 (not theirs), `FIELD_VALUE_INVALID` 422            |
| `conversation.rename`    | `/conversation/rename`    | `operationId`, `conversationId`, `title`                                                    | `conversation:write`, and the caller is the owner                                                                     | `SCOPE_NOT_GRANTED` 403, `NOT_FOUND` 404, `TRANSITION_NOT_PERMITTED` (body purged), `FIELD_VALUE_INVALID` 422 (title 1 to 120)         |
| `conversation.set_scope` | `/conversation/set_scope` | `operationId`, `conversationId`, `page` (`{"address":<path>,"shows":<label>}` or `null`)    | `conversation:write`, and the caller is the owner                                                                     | `SCOPE_NOT_GRANTED` 403, `NOT_FOUND` 404, `TRANSITION_NOT_PERMITTED` (body purged), `FIELD_VALUE_INVALID` 422 (page)                   |
| `conversation.models`    | `/conversation/models`    | `conversationId?` (absent or `null`: the empty drawer)                                      | `conversation:write`; a named conversation is the caller's own                                                        | `NOT_FOUND` 404 (a client, not theirs, another business), `SCOPE_NOT_GRANTED` 403 (no `conversation:write`), `FIELD_VALUE_INVALID` 422 |
| `conversation.set_model` | `/conversation/set_model` | `operationId`, `conversationId`, `model` (an offered model's id, or `null` for the default) | `conversation:write`, and the caller is the owner                                                                     | `SCOPE_NOT_GRANTED` 403, `NOT_FOUND` 404, `TRANSITION_NOT_PERMITTED` (body purged), `FIELD_VALUE_INVALID` 422 (model not offered)      |
| `conversation.archive`   | `/conversation/archive`   | `operationId`, `conversationId`                                                             | `conversation:write`, and the caller is the owner                                                                     | `SCOPE_NOT_GRANTED` 403, `NOT_FOUND` 404, `TRANSITION_NOT_PERMITTED` (already archived)                                                |
| `conversation.unarchive` | `/conversation/unarchive` | `operationId`, `conversationId`                                                             | `conversation:write`, and the caller is the owner                                                                     | `SCOPE_NOT_GRANTED` 403, `NOT_FOUND` 404, `TRANSITION_NOT_PERMITTED` (not archived)                                                    |

`conversation.allowance` (AW-04, U10) is the drawer's allowance line:
`{ ok: true, allowance: { set, currency, limitMinor, leftMinor, conversation: { spentMinor, heldMinor } } }`,
the planning cap (`set` false is the default, AUD 50), what is left of it
across the business, and the named conversation's settled spend and held
amount (nothing, with none named). The cap and what is left are the
business's, so it is the team's only: owner, administrator and member alike
while they hold `conversation:write` across the business, a member seeing the
same cap `settings.read` shows (owner ruling, 1 October 2026). A member
without it is refused before any figure.

`conversation.set_scope` is "Add page to context" (CS-7.31): one slot, so a
second page replaces the first, and `null` clears it. The address is a page of
this product: one leading slash, never two and never a slash then a
backslash, printable ASCII with no backslash, at most 300 characters; what it
shows is 1 to 200 characters with no control character. Migration 0094
refuses the same rows as the backstop. Neither write moves the last activity,
which measures the exchange. Both answer the conversation's id and address
only, so the title and the page are stored on the conversation and nowhere
else. Each attempt writes the command's own one audit event (with the
payload's digest) and no other: this is what the ticket's "not audited" means
here, as for MP-6-2.

`conversation.archive` and `conversation.unarchive` take a thread off the tab
row and put it back (#2209 C), the owner's alone. `conversation.list` leaves
out an archived thread; its address still opens it, `conversation.read` shows
when it was archived (`archivedAt`, null while on the row), and nothing of it
is removed. While archived it takes no message, title, page or model
(`TRANSITION_NOT_PERMITTED`, naming the archive); a purged thread is archived
and brought back all the same. Asking for the state it is in already is
refused and writes nothing. Neither moves the last activity, and each answers
the conversation's id and address only.

`conversation.models` and `conversation.set_model` are the drawer's model
picker (CS-7.30). The read answers `{ ok: true, models, chosen }`: each model
offered as `{ id, provider, reach, ceilingMinor }`, the exact model id, its
provider and route reach, and its price-book entry (the most one call may
cost, in AUD cents), from the code catalogue
(`core-connectors/src/conversation-models.ts`), and the conversation's choice
or `null` for the default, the first offered. What is offered is one rule
(`offeredModels`, `commands/conversation-model.ts`): this install's
conversation provider's models; on a conversation opened on a client's task,
only those the client's model egress allows (CS-7.40: off offers nothing, a
providers list only those providers, each assessed); on one whose task the
caller cannot see, nothing. The write keeps the choice on the conversation
(`conversations.model_id`, migration 20261006205800) under its row lock. A
model chosen before the first message goes in `conversation.start` as `model`,
asked by the same rule on the row the start inserts and kept before it
commits, so the first exchange asks for it; one not offered refuses the start
(`FIELD_VALUE_INVALID` naming `model`, never echoing it) with no message kept
and no call made. The exchange asks the same rule again before any call: a choice no longer
offered answers `MODEL_NOT_OFFERED` and sends nothing. The chosen model is sent
to the provider and the call row records the model the answer names
(`model_calls.model_id`, 0098). A plain conversation call holds nothing (0107);
the ceiling is what a priced answer is held against.

The answer to `conversation.read` is the conversation (id, address, title,
subject, scope, page, created, last activity, body purged at), its `messages` or
`null` once purged, the current `wrapUp` and `wrapUpHistory`, newest first.
In a chat opened on no task, an agent reply carries `targets` (#1666): the
tasks the conversation had created that the asker could use when it was asked,
each as `{ n, taskId, revision }` (its place among the created tasks, the
revision read), and `pick`, true when more than one had been created. The
snapshot is kept with the reply (`conversation_reply_snapshots`,
`conversation_reply_targets`) and given back unchanged on a retry, but only to
the conversation's owner, each target only while they may read it and it is
not trashed or a client's, never renumbered. The exchange's own reply carries
the same field. The drawer draws such a reply's edit as a card the person
picks the task on (`apps/web/src/assistant/targets.ts`): one task is named by
its title and key, and more than one is a required pick, each row read live
with `task.read`, 5 at a time. The click is `task.update` at the target's
revision with operation id `task-proposal:<messageId>`, and the chosen task's
id is kept in the tab by the reply, so a retry or a reload sends it again;
no later choice pushes it out, and a choice the tab cannot keep is not sent.
Malformed targets draw no card.
A site change (#1988): the exchange gives the model the business's own bound
pages the caller's `run:write` reaches, at most 20, each as
`{ repository, page }` inside the `page` field (`coveredOwnSitePages`,
`core-records/src/site/party-sites.ts`); a client's site is never listed, and
no page's file. A reply may end with a `site_change` task block naming one of
them, the text `before` and `after` (each one line of plain words and
punctuation, single spaces, at most 200 characters: the request's own rule
from #1987),
`client` (`internal`) and `estimate` minutes. The exchange's fresh reply
carries `sitePages`, the list it gave, and `conversation.read` carries
`sitePages` as the reader's grant reaches them now. The drawer reads such a
block only on a listed page and draws it as the plan played back; the click
is one `task.create` and nothing else (no `task.assign`), whose description is the plan's fixed
section (`core-wire/src/site-plan.ts`) and whose estimate is the plan's.
`sitePlanRequest` reads that section back as the `live_correction.request`
operands the agent asks.
No agent entry reaches any of them: the agent's side of an exchange is
written by the product's exchange, never by an agent calling in. The message
text is stored in `conversation_messages` and nowhere else: the answer and the
operation register carry ids and the address, and the audit event the
payload's digest.

The exchange (AW-03, `commands/conversation-exchange.ts`). Where the
deployment started a broker, `composeApi` mounts `answerConversation` beside
`executeModelCall`, and after `conversation.start` or `conversation.message`
is applied on the person path the API asks it for the agent's answer, after
the command has committed: the message stays kept whatever the answer is. It
resolves the caller again, asks that they still hold `conversation:write` (as
`conversation.read` asks of an owner), finds the message as the caller's own
person message in a conversation of this business whose body is kept, and
sends its
words through AW-01's conversation seam (`callModelInConversation`,
`model.conversation_answer`, the owner's own session, local routes only,
nothing held). A conversation on a paid model (#1508) asks its provider's own
operation (`model.conversation_answer_openrouter`) on the held path instead:
offered only to a person on `OPS_OUTSIDE_MODEL_PEOPLE` in a conversation with
no client page, it holds its most against the AI chat budget, is judged again
at the handoff to custody, and settles with its reply kept in that one
transaction (`BUDGET_UNAVAILABLE` with what is left, `PROMPT_TOO_LARGE`,
`CUSTODY_NOT_ADMITTED`, or a held cost). The answer is kept as an `agent` message whose
`answers_message_id` names the question (0099: one reply per message, in the
same conversation), in a second transaction under the conversation's row
lock, which then holds the caller's conversation grants for share without
waiting (a revocation either is seen there or waits for the reply to commit; a
grant being changed at that moment, even by a revocation then refused, keeps
nothing, and the person asks again) and asks the grant again at
the clock after the locks, so a grant that lapsed while it waited no longer
counts. The HTTP answer then carries `reply` beside the command's own fields:
`{ answered: true, messageId, body }`, or `{ answered: false, code, words }`
in fixed words (`LOCAL_MODEL_REQUIRED`: models are off for this material and
nothing was sent, AW-03 egress off; `RATE_LIMITED`; anything else, an answer
that could not be used and nothing kept). No `reply` means nothing answers: no
broker, the grant revoked, or the message is not the caller's to have
answered. A repeat of the same operation finds the reply kept and answers with
it while the grant holds; the model is not asked again. The register stores the command's answer only, so the model's
words are in the reply's row and nowhere else.

Two system operations, the worker's and no person's command
(`commands/conversation-lifecycle.ts`), each take the conversation's row lock
first, the lock `conversation.message` takes:

- `writeWrapUp` after 24 hours quiet writes the next wrap-up version from
  records, and no word of the conversation: seven pointer-and-fact
  items (opened, scope, exchange, tasks created, runs started, gates raised,
  cost) and item 8, what was left open, as pointers or "nothing left open". It
  is idempotent on the conversation and its last activity.
- `purgeConversation` removes the body, the title, the subject and the page the
  conversation was about, and keeps its id, scope and times and every wrap-up. It answers `WRAP_UP_ABSENT` without a wrap-up covering the last
  activity (the database refuses the delete too), `WORK_OPEN` while cited or
  started work is open, `NOT_DUE` before the window has passed since the later
  of the last activity and the work's end, and `WINDOW_UNREADABLE` when
  `conversation_window_days` is missing, not a whole number, under seven, or
  over `retention_window_days`. A purged conversation answers `replayed`, with
  no second audit event (`conversation.purge`, actor the business's worker).

Both compare a wrap-up's `activity_through` with the conversation's
`last_activity_at` in SQL, so the covering check holds to the microsecond.
`sweepConversations` (`commands/conversation-sweep.ts`) is one pass over one
business: the wrap-up for each quiet conversation without one, then the purge
for each whose covering wrap-up existed before the pass, never both in one
pass. The purge candidates page through the wrapped bodies past the floor and
weigh each with the purge's own `WORK_OPEN` and `NOT_DUE` check (`purgeHold`): a
held one is reported and passed over, and the page limit counts only those the
purge would take. A task trashed before it ended counts as ended work at its
trash time. Each conversation is its own transaction under a lock timeout, so a
failure is that conversation's alone, reported with its body kept; an
unreadable window stops the purge for the business and the report says so.
The purge's operation identity is derived from the conversation and its last
activity, so a retried pass asks for the same purge. Raising a failure as an
inbox item is INB-1's.

Two entries run the pass. `apps/api/server.ts` runs it at start and every hour
(`conversation-sweeper.ts`). The hosted function runs it beside its
reconciliation pass (`hosted-conversations.ts`), as `CONVERSATION_SWEEP` says:

| `CONVERSATION_SWEEP` | What the function does                                                         |
| -------------------- | ------------------------------------------------------------------------------ |
| unset or `off`       | nothing                                                                        |
| `wrap-ups`           | writes the wrap-up of each quiet conversation; deletes nothing                 |
| `purge`              | the same, and deletes each body whose window has passed; this cannot be undone |

Any other value stops the start. It covers the businesses of
`RECOVERY_BUSINESS_KEYS`. A round takes at most five conversations of each kind
in a business and ends within 1.5 seconds, the statement running then cancelled
and its one conversation left as it was. The next round comes a minute after one
that found work and an hour after one that did not, with the first request to
the environment's own host. A wrap-up names the API's build, which
`scripts/ops/release.ts` writes into the bundle.

Which conversation created a task is a fact of the task's creation audit
event: `audit_events.origin_conversation_id` (0093), a same-business
reference to `conversations`, in the chain's one hash formula
(`audit_event_hash`, fourteen arguments since P20). A null adds nothing to the hashed
text, so events without one hash as they did before 0093. The command that
creates a task from a conversation sets it; until that command exists, the
wrap-up's "tasks created" item says no task records the conversation.

## The model call

`model.call` (AW-01) is one priced model call, made by the lease holder
through the credential broker. The caller names the lease, its fence, a
catalogued operation and the prompt's fields; it never names a destination, a
credential, a price, the run's step or itself. The step is the one the lease's
attempt was reserved for, read under the lease (`stepOfLease`).

| Route                              | Body                                                                                                                                 | Authority                                                                                                            |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| `/api/a/b/:key/model/call` (agent) | `operationId`, `leaseId`, `fence`, `operation`, `fields` (each `name`, `source`, `value`, or `name` and `from`, `{ recordId, key }`) | the delegation the pickup minted, on the lease's task (`write`); then the broker's six facts, from rows, under locks |
| `/api/b/:key/model/call` (person)  | as above                                                                                                                             | refused `SCOPE_NOT_GRANTED`: the call is the run's worker's, not a person's                                          |

It runs in two parts (`commands/model-call.ts`). The agent entry runs the row
`modelCallRow` (`commands/agent-operations.ts`) through
`executeAgentOperation` (`commands/agent-envelope.ts`) unchanged: the login,
the register and its replay, the operands, the delegation and the surface row.
Its serve is the broker's reserve (`reserveModelCall`,
`core-custody/src/broker-reserve.ts`) in the same transaction, so the hold at the
operation's priced maximum, the prompt copy's registration, the register row
and the audit event commit together. A repeat of the operation id replays the
register row and sends nothing; two at once cannot both hold, because the
second waits at `enter`'s door (#932) and replays, the register's identity key
the backstop. After that commit the broker starts the call, sends it through
custody and settles it
(`sendReservedCall`), re-reading the task's client link, the lease, the
delegation and the reservation under their locks, so authority lost in between refuses the call when its
effect applies. The start sends only a call it moves from `reserved` to
`dispatched` itself: a second send of the same hold, at once or later, or a
hold the sweep released meanwhile, sends nothing (`EFFECT_NOT_RECONCILABLE`).

A model turn (#1623 R3) is the same route with `kind: 'turn'`, `turnOrdinal`,
`tools` and `parts` in place of `fields`, to an operation that takes a turn
(`model.replay_turn`, or `model.agent_turn`, the one key the agent's runner
names, #2091). Each part is a reference the broker reads under the
call's locks, never free text: `{ ref: 'task', taskId, revision }` (the
attempt's own task at its current revision, with `toolCallId` as a tool
result), `{ ref: 'answer', callId, text, toolCalls }` (an earlier answer of
this attempt, carried back with the bytes it returned), and `{ ref:
'correction', correctionId, toolCallId }` (#1624 R7: a `live_correction.request`
result, bound only to a row of this business on the run's task requested under
the run lease's own delegation, and shown to the model as its id and state
alone). `tools` is the agent's catalogue (`AGENT_TOOLS`): `task.read` with
`{ taskId }`, and `live_correction.request` with exactly the operands a person
sends, `{ taskId, page, word, replacement }`; a tool outside it, a wider or
narrower request, a typed base revision, and a result answering another tool's
call are `TURN_MALFORMED`. Every operand is a string of 1 to 4,096 units
(#2091). An operation that declares a `tools` field is also sent the offered
names (the owner's plan's turn); the replay turn declares none. A turn whose
request is over its route's body limit is refused `PROMPT_TOO_LARGE` before any
hold, with nothing held, offered or sent. `turnOrdinal` must be
the attempt's count of calls. Before any hold, a turn out of shape or order is
refused `TURN_MALFORMED`, a wrong ordinal `TURN_ORDINAL_STALE`, and a part the
broker cannot bind (an altered answer, another attempt's or business's answer,
another task, a stale revision, free text, and for now any `{ ref:
'definition', path, digest }`, whose read path waits on #1904)
`PROVENANCE_UNBOUND`, in the same bytes whoever's it was; each records its step and ends the attempt `cancelled`
([RUNTIME.md](RUNTIME.md), "The model call's ledger"). A settled turn also
answers `toolCalls`, and the call that reached the attempt's limit answers
`terminal: 'call_limit'`. An answer whose calls are not this turn's to make (a
tool it did not offer, operands of another shape, an id used twice or by an
earlier call) is held as unknown, whole, before the worker sees any call, so
no tool runs (#2091).

The answer is the call as its ledger row stands: `callId`, `state`,
`reservedMinor`, `actualMinor`, `observedMinor`, `drop`, and `text`, the
model's words, only on the request that made them. A call held as unknown
liability also answers `dropCause` (`provider_unavailable`, `connection_lost`,
`worker_lost`, or null for a failure that is no drop), `fault` (`provider`,
`network`, `ours` or `undetermined`) and `providerCode` (the provider's
refusal code, such as `http_503`, or null when none arrived); the worker hands
the run back `dropped` with that cause (AW-10, [RUNTIME.md](RUNTIME.md), "The
model call's ledger"). The words are never stored,
so a replay answers the ledger's state without them. A reserve refusal is the
register's code (`LEASE_NOT_OWNED`, `LEASE_EXPIRED`, `AUTHORITY_LOST`,
`DECISION_STALE`, `OPERATION_NOT_CATALOGUED`, `EFFECT_NOT_RECONCILABLE`,
`SOURCE_UNREADABLE`,
`LOCAL_MODEL_REQUIRED` 501, `CLIENT_MODEL_USE_OFF` (the task's client has
model use off, C60; a client's task offered a subscription route is
`SUBSCRIPTION_NOT_FOR_CLIENT_WORK` instead, owner line 72), the four
`SUBSCRIPTION_` codes, `SUBSCRIPTION_NOT_OWNER_STARTED` (the owner's ChatGPT
plan's route carries only runs the owner proposed and approved on a task the owner
created, #1620 P4), `RATE_LIMITED`, `BUDGET_UNAVAILABLE`); one recorded
as a step keeps its `model_calls` row. A refusal recorded as a step is
definitive (#1623 R1): in the same transaction the attempt records its outcome
(`cancelled` with the code, the run outcome contract in
[current-decisions.md](../current-decisions.md)), its unsent holds are released,
its lease ends and its delegation is retired, so every later call on that lease
is refused as an ended lease is. The answer is a retained refusal, judged again
on the agent's login, session and delegation after its last lock wait: one
that ended meanwhile is refused instead, and nothing commits.
`BUDGET_UNAVAILABLE` is the approved ceiling reached: the run stops and asks in
the same transaction (AW-05, the budget wait in [RUNTIME.md](RUNTIME.md)), and
the attempt records `budget_wait`. `RATE_LIMITED` is recorded as a step and
ends the attempt; it answers two ceilings,
each counting a call from its hold until it ends, and a reconciliation pass's
provider lookup while its slot lasts (AW-10, [RUNTIME.md](RUNTIME.md)): the business's own per
operation, and its fair share of the route's, which is the installation's.
The business's own is a durable limit (`hasRoom`, `core-records/src/tenancy/limit.ts`):
a count read back from the records under a lock keyed by the business, against
its maximum, held to commit. It is the one limiter: C33's occurrence rates and
run ceiling reuse it with their own counts.
A business with calls in flight on a route holds no more than the route's
ceiling divided by the businesses in flight there, itself counted. The share
is read through `model_route_room` ([DATA.md](DATA.md), "What the tenancy proofs are"),
under one lock per route. A malformed operand is `FIELD_VALUE_INVALID` by name, and
its value is never echoed into the audit.
A person's call from their own conversation takes no lease and holds no money:
local routes only, and nothing reaches it from the wire yet (the conversation
exchange that calls it is SL12's; [RUNTIME.md](RUNTIME.md), "The model call's ledger"). Where no broker is configured the
agent envelope's own `model.call` row answers `DEPENDENCY_NOT_LANDED` 501 after
the delegation check (`AGENT_OPERATIONS`).

A field is supplied, `{ name, source, value }`, or bound to the row it is
read from, `{ name, from: { recordId, key } }` (S3). A supplied field's
`source` is the caller's statement and only narrows: a claimed
`business_internal` counts as `outside`, so the field stays local. A bound
field reads what the agent may read: the run's own task, held `for share`,
and a field the task spine marks `shared`. The broker takes the value from
the row and finds the source itself: `business_internal` only when one of
the business's people entered the task through the app, the API or the
command line and no agent or worker has written to it since; otherwise
`outside`. The field reaches a cloud route only where the source is
`business_internal` and the operation also declares the field
business-internal (`effectiveClass`, `core-connectors/src/data-class.ts`;
`broker-sources.ts`). Any other row (another task, another business's, a
made-up id), a field the agent is not shown, a key the task does not hold as
text, or a task in the trash is `SOURCE_UNREADABLE` 422, recorded as a step,
in the same words whoever's row it was. The start reads the rows again, and a row that stopped being a
business-internal source since the hold releases the call unsent
(`LOCAL_MODEL_REQUIRED`); the values sent are the ones read at the start.

### The worker's own stop, `run.end`

`POST /api/a/b/<business>/run/end`, on the agent prefix only, under the
delegation the pickup minted (`run.end` is among its permitted operations).
The body is `{ operationId, leaseId, fence, endCode }`. `endCode` is one of
the codes only the worker can see (`TOOL_NOT_CATALOGUED`, `TOOL_REFUSED`,
`TURN_MALFORMED`, `TRACING_NOT_ALLOWED`, `DEFINITION_MISMATCH`, `ANSWER_LOST`)
or the door's refusal of its call while its delegation was live
(`SCOPE_NOT_GRANTED`, `GATE_SHUT`, `DELEGATION_EXCLUDES_OPERATION`,
`OPERATION_ID_REUSED`); the server derives the outcome and never takes one from
the body. `ANSWER_LOST` needs a call still open or any settled call of the
lease, `CALL_LIMIT_REACHED` a call still open or the attempt's latest call
settled, and `DEFINITION_MISMATCH` the pinned file's own mismatch, read again;
otherwise the end is `TRANSITION_NOT_PERMITTED` and nothing is written.

Under the run, the lease and its delegation, in the lock order, it reads the
lease and its fence again, then records the attempt's outcome and retires the
work: unsent holds released, the lease released, the delegation revoked. A
call still dispatched makes the outcome `unknown_provider_outcome /
OPEN_CALL_AT_STOP`, the claimed code kept as its stop cause; a claimed
`ANSWER_LOST` is itself unknown, so that row has no stop cause. The answer is the
retained refusal `RUN_ENDED` 409, `names` the outcome and its code, committed
with its register row and audit event; the same operation id replays it, and
the same id with other operands is `OPERATION_ID_REUSED`. A delegation revoked
or a session ended while it waited is refused (`DELEGATION_NOT_LIVE`,
`AUTH_SESSION_EXPIRED`) and commits nothing. A person has no `run.end`
(`SCOPE_NOT_GRANTED`); a person stops work with `task.cancel`. The task's
execution read gives each run its latest attempt's `runOutcome`
(`{ attemptId, outcome, endCode }`, or null).

## The answers at the budget stop

A run stopped at its approved ceiling waits for a person (AW-05,
[RUNTIME.md](RUNTIME.md#the-answers-at-the-budget-stop)). The two answers are
commands on the person prefix, and the command line and the app's client post
them to the same routes. Both name the task, the run on it and the ask the
person was shown (`askId`, the stop's id in `task.read`'s ledger), and neither
writes the task record, so neither takes an `expectedRevision`.

| Operation                | Route                                | Body                                                                   | Authority                                                                                                                       |
| ------------------------ | ------------------------------------ | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `run.top_up`             | `/api/b/:key/run/top_up`             | `operationId`, `recordId`, `runId`, `askId`, `amountMinor`, `currency` | `decide` on `billing`, asked of the task named in `recordId`; the runtime asks it again of the run's task under the run's locks |
| `run.end_at_budget_stop` | `/api/b/:key/run/end_at_budget_stop` | `operationId`, `recordId`, `runId`, `askId`                            | `decide` on `gate`, asked the same way                                                                                          |

## The hand-over and the handback

AW-11. The holder of a lease hands part of its work to a helper agent that can
do strictly less (`run.delegate_child`), and the helper hands its result back
(`run.child_handback`). Both are served on the agent prefix only
(`commands/agent-child.ts`); the person prefix refuses both
`SCOPE_NOT_GRANTED`.

| Route                                      | Body                                                                                                                                 | Authority                                                                                                                  |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------- |
| `/api/a/b/:key/run/delegate_child` (agent) | `operationId`, `leaseId`, `fence`, `helperActorId`, `purpose`, `collections`, `actions`, `expiresInSeconds` (1 to the lease maximum) | the caller's own delegation, on the lease's task (`run:write`); the runtime binds it to the lease at its fence under locks |
| `/api/a/b/:key/run/child_handback` (agent) | `operationId`, `outcome` (`completed`, or `partial` with `refusal`, a registered code)                                               | the helper's own child credential, bound to its login; no grant, so a revoked or run-out child still hands back            |

The body is read by its JSON types before any authority, each fault
`FIELD_VALUE_INVALID` by name (a purpose and each collection is a short key;
actions are the grant model's; `decide` is refused by the mint,
`DELEGATION_EXCLUDES_DECISION`), and a field the row does not describe is
`COMMAND_BODY_INVALID`. A helper that is not an agent of this business is
`FIELD_VALUE_INVALID` on `helperActorId`, one answer for a person's id and a
made-up one. A set that is not strictly narrower is `DELEGATION_WIDENS`.

The hand-over answers the helper's one-call pickup (AUTHORITY.md,
"Sub-delegation"), its `credential` in the clear on this answer only. The
register keeps the answer without it; a repeat of the operation id
re-authorises the parent, finds the child still live and its own, and derives
the credential again under its pinned key. A child handed back, withdrawn or
run out releases nothing (`DELEGATION_NOT_LIVE`). The handback answers
`childDelegationId` and `outcome`; its replay is released only to the same
helper presenting the same credential. A second handback is
`DELEGATION_NOT_LIVE`.

## The plan accept

A person's one click on a plan (AW-04, [RUNTIME.md](RUNTIME.md#instruction-files-pinned-by-digest))
is `task.accept_plan`: the approval of the plan's gate, as `task.decide`
approves one, with the plan bound to the decision and the run's instruction
file pinned in the same transaction. The command line and the app's client
post it to the same route. No agent reaches it: an agent may propose a plan,
never activate one.

| Operation          | Route                          | Body                                                                                                                                                          | Authority                                                                                          |
| ------------------ | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `task.accept_plan` | `/api/b/:key/task/accept_plan` | `operationId`, `gateId`, `versionId`, `note`, `planText`, `plan`, `entryPath`, `paths`, `ceilingMinor` and `currency` (optional), `conversationId` (optional) | `decide`, asked of the gate's own task as `task.decide` is; `decide` asks it again under its locks |

`versionId` is the plan version shown beside the button; a newer reply makes
it stale and the accept is `PROPOSAL_SUPERSEDED` 409. `planText` is the exact
words the person read (1 to 20,000 characters). `plan` is the structured
record `{ steps: [{ key, title, after }] }`: a lower-case slug per key, each
`after` naming earlier keys of this plan, no other fields, no duplicate keys or
references, no cycle; anything else is `FIELD_VALUE_INVALID` 422 naming `plan`
(or `planText`), before any write. `entryPath` and `paths` (up to 50) name
files in the server's instruction root (`OPS_ASTRO_INSTRUCTION_ROOT`); an odd
path, a symlink, a name outside the root, a directory or a missing file is
`DEFINITION_UNAVAILABLE`. With no root configured the accept is
`DEPENDENCY_NOT_LANDED`. `ceilingMinor` and `currency` are the rough cost the
card drew, sent together or not at all (half of one, or a fraction of a minor
unit, is `FIELD_VALUE_INVALID` 422); under the locks, a ceiling other than the
version's maximum and currency is `VERSION_STALE` 409 and nothing is approved
or held. Callers that draw no ceiling send neither. `conversationId` is the caller's own conversation
or `NOT_FOUND` 404, and becomes the audit event's origin. The accept is
activity in that conversation, as a message is: a wrap-up written before it no
longer covers it, and the next one, at quiet, lists the run and gate. Every other refusal
is `task.decide`'s. It answers the approval's detail with `runId`, `pin`,
`manifestDigest`, `planRecordId`, `textDigest` and `recordDigest`. A repeat of
the operation id replays it; a changed body is `OPERATION_ID_REUSED`.

**The plan accept fires nothing (AW-08).** It lets the agent work under its
lease; it never releases an effect. The agent hands its output back with a
successor (`task.handback`'s `successor`), and that version is the reviewed
output. Its accept, by `task.decide` or `task.accept_plan`, is the launch, and
only a lease on a reviewed output may `task.dispatch`. Any other approved
version is `LAUNCH_NOT_DECIDED` 409 before any mark, and nothing is written.
The worker (`apps/worker`) answers that refusal by running its step runner's
compute under the plan's lease (#1623 R3, `apps/worker/step-runner.ts`). The
shipped worker's runner is the agent's (`apps/worker/agent-runner.ts`, #1717
R8b), its turns `model.agent_turn` (#2091). The `api` and `local-gpt`
installs answer it with the replay provider, beside `model.replay_compose` and
`model.replay_turn`. A carried deployment whose settings hold the owner's plan
route answers it on the plan, offering the plan the turn's tools under the
plan's names (`task_read`, `live_correction_request`, #2115). The plan's calls
come back under the catalogue's names; one outside that table, with arguments
other than its tool's operands exactly, or under an id used twice, makes the
answer malformed, so a written one is held as unknown and no tool runs. An uncarried Ollama install, or a carried one with no plan route,
does not catalogue it (`OPERATION_NOT_CATALOGUED`), and an install with no
broker refuses the turn; either way the attempt ends there. The worker has no
runner of its own: a test that is not about the compute hands one that
computes nothing. A success hands the work back as its
successor (outcome `handedBack`, with the successor's gate and version), and
the next pass after a person's accept picks up the launch and applies it. Any
other end (outcome `ended`, with its outcome and code) hands nothing back: the
stop that ended it already recorded the attempt's outcome.

A completed `task.handback` records its attempt's `success / COMPLETED` in the
same transaction. Under its locks, before it writes anything, it refuses
`TRANSITION_NOT_PERMITTED` 409 an attempt that already has an outcome, has a
model call `reserved`, `dispatched` or `liability_unknown`, or has a marked
step its own observation has not settled: none of those is a success. A
dispatched step whose observation settled it (`settled`, its cost priced) is
known, and hands back its success. A launched step dispatched and never
observed hands back too (INB-1): its hold stays whole as an unknown liability
for a person, the launcher's item is owed, and the attempt's outcome is
`unknown_provider_outcome / LIABILITY_UNKNOWN`, never a success.

A run's state revised (MP-6-2) is the agent page's one write. It names the
task and the run on it too, and carries the version it read (0 before the
first) instead of an `expectedRevision`. It is also on the agent prefix, under
a delegation minted with `run` (the agent is the recorded actor).

| Operation          | Route                          | Body                                                                           | Authority                                                                                              |
| ------------------ | ------------------------------ | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------ |
| `run.revise_state` | `/api/b/:key/run/revise_state` | `operationId`, `recordId`, `runId`, `expectedVersion`, `knowledge`, `unknowns` | `write` on `run`, asked of the task named in `recordId`; an agent's, of its delegation on its own task |

It answers `detail: { runId, version }`. `knowledge` and `unknowns` are lists of
up to 50 non-empty texts of at most 2,000 characters; anything else is
`COMMAND_BODY_INVALID` naming the field. A version other than the newest is
`VERSION_STALE`, and a run not on the named task answers as a made-up one
(`reviseStateOnRun`, `commands/run-state.ts`). A task in the trash is
`NOT_FOUND`, and so is one binned while the revision waited for it.

The handlers are `topUpOnRun` and `endOnRun` (`commands/run-answers.ts`), over
`topUpAtBudgetStop` (`core-runtime/src/budget-answer.ts`) and `endAtBudgetStop`
(`core-runtime/src/budget-end.ts`). Their `heldMinor`, `releasedMinor` and
`spentMinor` are minor units as decimal strings, exact past what a JSON number
holds, in the answer and in the operation's stored replay.

- **The top-up** answers `detail: { runId, state: 'applied', answerId,
heldMinor }`, and the run is back in the queue for a fresh pickup. Above the
  business's four-eyes threshold the first person's answer is
  `detail: { runId, state: 'awaiting_second', approvalId, thresholdMinor }`
  and applies nothing; a second, distinct holder sending the same amount
  completes it. `amountMinor` is a whole number of the currency's minor units
  above zero and `currency` the envelope's three-letter code.
- **The end** answers `detail: { runId, state: 'cancelled', answerId,
releasedMinor, spentMinor }`. The task stays open for a person. It reaches a
  task in the trash, as `task.cancel` does; a top-up does not.
- **Refusals.** A task not in this business, a run that is not on the named
  task, and a made-up run are all `NOT_FOUND` 404, the last two with the same
  bytes. `SCOPE_NOT_GRANTED` 403 for a caller without the grant on that task.
  From the runtime: `FOUR_EYES_REQUIRED` 409 naming the threshold (the same
  person twice), `SCOPE_NOT_GRANTED` naming the plan approver while they still
  hold `billing:decide`, `FIELD_VALUE_INVALID` 422 (the amount, the currency,
  or a second approval of a different amount), `CAP_BINDING_MISMATCH`,
  `BUDGET_EXHAUSTED` (the business cap is the hard ceiling), `LINEAGE_TERMINAL`
  and `TRANSITION_NOT_PERMITTED` 409 (the run is not waiting, the ask is
  already answered, or `askId` is not the ask the run waits on: an answer to
  an earlier stop never applies to a later one). A refusal writes nothing.
- **No agent answers.** Neither row is in `AGENT_SURFACE`: the agent prefix
  answers `DELEGATION_EXCLUDES_OPERATION` 403 with or without a delegation.
- **Recent sign-in.** `run.top_up` holds `billing:decide`, so C59's step-up
  asks it in the envelope: `STEP_UP_REQUIRED` 403 past 60 minutes while the
  business's money step-up setting is on (`C54 recent sign-in`). The end holds
  `gate:decide`, which the step-up does not ask.
- **Not here yet.** The question and its two buttons in the conversation where
  the plan was approved (AW-04).

## The launch and its receipt

AW-08 part (b) ([RUNTIME.md](RUNTIME.md#the-launch-is-the-effect-gate)). The
launch is the accept of the reviewed output's exact version; accepting the
plan never releases an effect.

- **`task.dispatch`** (the lease's holder, agent prefix) rechecks the facts
  under its locks and refuses, writing and marking nothing: `AUTHORITY_LOST`
  409, `PROPOSAL_SUPERSEDED` 409, `LINEAGE_TERMINAL` 409, `DECISION_STALE` 409
  (a reset approval), `LAUNCH_NOT_DECIDED` 409 (work approved by the plan
  accept rather than a launch), `CLIENT_SIGNOFF_REQUIRED` 409 (the business
  requires the client's sign-off, which the portal records in phase 8; until
  then the work stays held), then the lease's and the budget's codes as
  before.
- **`task.observe`** takes an optional `receiptLink`: the link the provider
  answered with, as the worker passed it on. It is kept only when it is
  `https:` on the step's declared host, with no user, port, query or
  fragment, at most 512 characters and already in its parsed form; any other
  value, a non-string included, is stored as absent and the observation goes
  on. It is written with the first observation and never after.
- **`task.receipt`** adds `link`: the kept link, or `null` when none was kept,
  which a reader shows as text and never as a link. Nothing on the receipt
  undoes the effect.

## Source-to-route manifest

Every route is generated from `COMMAND_SURFACE`
(`packages/core-wire/src/surface.ts`, 29 writes and 7 reads) by
`mountSurface` in `createApi` (`apps/api/app.ts`), once for the person prefix
and once for the agent prefix, with the path from `pathOf` in the same file.
The command line builds its verbs from the same table (`VERBS`,
`apps/cli/client.ts`) and posts them to the person prefix, or to the agent
prefix when a call asks for it. Both mounts are `PREFIX` in
`core-wire/src/surface.ts` (`/api/b/` and `/api/a/b/`), and the delegation header's
name is `DELEGATION_HEADER` there, which `apps/api/app.ts` imports.
`GET /api/health` (its route in `composeApi`, `apps/api/server.ts`) is the one
route outside the table. Every name is routed on both prefixes. The tables say
where each is served and where it is refused.

No test keeps a second list of names.
`tests/acceptance/surface-inventory.test.ts` enumerates the surface from
`COMMAND_SURFACE` itself over four surfaces: the person prefix, the agent
prefix, the command line (`apps/cli/client.ts`) and the web client
(`apps/web/src/operations/client.ts`). A row added to the table is a new case
there, and a row one surface cannot reach fails it.

Every row below is a `COMMAND_SURFACE` declaration. Cites are symbols, not line
numbers. A person-prefix write is the entry of that name in `HANDLERS`, which
`handleCommand` calls (`commands/handlers.ts`), and a person-prefix read is the
`serve` of the row of that name in `READ_CATALOGUE` (`reads/catalogue.ts`),
which `serveRead` runs (`reads/dispatch.ts`). The tables name the function each
case calls.

The five support controls, with their owning functions:

| Operation                | Person route                            | Agent route                             | Handler                                                                                                                                                                               | Owning function                                                                                                                 |
| ------------------------ | --------------------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `grant.revoke`           | `/api/b/:key/grant/revoke`              | refused `DELEGATION_EXCLUDES_OPERATION` | `revokeGrantAsManager` (`commands/authority-controls.ts`)                                                                                                                             | `revokeGrant` (`authority/grants.ts`)                                                                                           |
| `delegation.revoke`      | `/api/b/:key/delegation/revoke`         | refused `DELEGATION_EXCLUDES_OPERATION` | `revokeDelegationAsManager` (`commands/authority-controls.ts`)                                                                                                                        | `revokeDelegation` (`authority/delegations.ts`)                                                                                 |
| `task.cancel`            | `/api/b/:key/task/cancel`               | refused `DELEGATION_EXCLUDES_OPERATION` | `cancelOnTask` (`commands/tasks-controls.ts`)                                                                                                                                         | `cancelAndClassify` (`core-runtime/src/recovery.ts`)                                                                            |
| `task.restart`           | `/api/b/:key/task/restart`              | refused `DELEGATION_EXCLUDES_OPERATION` | `restartOnTask` (`commands/tasks-controls.ts`)                                                                                                                                        | `restart` (`core-runtime/src/restart.ts`) → `propose`, with `refuseRestart` (`core-runtime/src/propose.ts`)                     |
| `task.heartbeat`         | `/api/b/:key/task/heartbeat`, own lease | `/api/a/b/:key/task/heartbeat`          | person: `heartbeatOwnLease` (`commands/tasks-lease.ts`); agent: the row's `serve` (`AGENT_OPERATIONS`, `commands/agent-operations.ts`) → `heartbeatLease` (`commands/tasks-lease.ts`) | `heartbeat` (`core-runtime/src/heartbeat.ts`)                                                                                   |
| `task.check`             | `/api/b/:key/task/check`, own lease     | `/api/a/b/:key/task/check`              | person: `checkOwnLease` (`commands/tasks-check.ts`); agent: the row's `serve` (`AGENT_OPERATIONS`) → `checkLease` (same file)                                                         | `recordCheck` (`core-runtime/src/checks.ts`)                                                                                    |
| `conversation.start`     | `/api/b/:key/conversation/start`        | refused `DELEGATION_EXCLUDES_OPERATION` | `startConversation` (`commands/conversations.ts`)                                                                                                                                     | `conversations`, `conversation_messages`                                                                                        |
| `conversation.message`   | `/api/b/:key/conversation/message`      | refused `DELEGATION_EXCLUDES_OPERATION` | `messageConversation` (`commands/conversations.ts`)                                                                                                                                   | `conversation_messages`                                                                                                         |
| `conversation.read`      | `/api/b/:key/conversation/read`         | refused `DELEGATION_EXCLUDES_OPERATION` | `readConversation` (`reads/conversation.ts`)                                                                                                                                          | `conversations`, `conversation_messages`, `conversation_reply_snapshots`, `conversation_reply_targets`, `conversation_wrap_ups` |
| `conversation.list`      | `/api/b/:key/conversation/list`         | refused `DELEGATION_EXCLUDES_OPERATION` | `listConversations` (`reads/conversation.ts`)                                                                                                                                         |
| `conversation.allowance` | `/api/b/:key/conversation/allowance`    | refused `DELEGATION_EXCLUDES_OPERATION` | `readAllowance` (`reads/allowance.ts`) → `readPlanningAllowance` (`core-custody/src/broker-planning.ts`)                                                                              |
| `conversation.rename`    | `/api/b/:key/conversation/rename`       | refused `DELEGATION_EXCLUDES_OPERATION` | `renameConversation` (`commands/conversation-tabs.ts`)                                                                                                                                |
| `conversation.set_scope` | `/api/b/:key/conversation/set_scope`    | refused `DELEGATION_EXCLUDES_OPERATION` | `setConversationScope` (`commands/conversation-tabs.ts`)                                                                                                                              |
| `conversation.models`    | `/api/b/:key/conversation/models`       | refused `DELEGATION_EXCLUDES_OPERATION` | `readConversationModels` (`reads/conversation-models.ts`)                                                                                                                             |
| `conversation.set_model` | `/api/b/:key/conversation/set_model`    | refused `DELEGATION_EXCLUDES_OPERATION` | `setModel` (`commands/conversation-tabs.ts`)                                                                                                                                          |
| `conversation.archive`   | `/api/b/:key/conversation/archive`      | refused `DELEGATION_EXCLUDES_OPERATION` | `archiveConversation` (`commands/conversation-archive.ts`)                                                                                                                            |
| `conversation.unarchive` | `/api/b/:key/conversation/unarchive`    | refused `DELEGATION_EXCLUDES_OPERATION` | `unarchiveConversation` (`commands/conversation-archive.ts`)                                                                                                                          |

The others. `runAgentCommand` (`commands/agent-envelope.ts`) refuses a
name outside `AGENT_SURFACE` before it reads anything else. Each name the agent
is served is a row of `AGENT_OPERATIONS` (`commands/agent-operations.ts`), and
its `serve` holds the case. `AGENT_SURFACE` and `BEFORE_PICKUP` are read off
the surface rows' own `agent` field (`COMMAND_SURFACE`), so the surface table
says what an agent reaches and `AGENT_OPERATIONS` says how each is served.
`tests/commands/agent-surface-derivation.test.ts` holds the two to one list.

| Operation                                  | Person prefix: owning function                                                            | Agent prefix                                                                                                                                                                           |
| ------------------------------------------ | ----------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `task.create`                              | `createTask` (`commands/tasks-write.ts`)                                                  | an agent credential's (API-2); under a pickup refused `DELEGATION_OUT_OF_PURPOSE`                                                                                                      |
| `task.update`                              | `updateTask` (`commands/tasks-write.ts`)                                                  | served under a live delegation, on its own task, `description`, `agent_brief`, `title`, `due`, `estimated_minutes` and `page_link` only (MP-4-7, MP-4-8, MP-4-12; `updateTaskAsAgent`) |
| `task.complete`                            | `setState` (`commands/tasks-state.ts`)                                                    | refused `DELEGATION_EXCLUDES_OPERATION`                                                                                                                                                |
| `task.reopen`                              | `setState` (`commands/tasks-state.ts`)                                                    | refused `DELEGATION_EXCLUDES_OPERATION`                                                                                                                                                |
| `task.comment`                             | `commentOnTask` (`commands/tasks-comment.ts`)                                             | served under a live delegation, `internal` audience only (the row's `serve`, `AGENT_AUDIENCES`)                                                                                        |
| `task.edit_comment`, `task.delete_comment` | `editTaskComment`, `deleteTaskComment` (`commands/tasks-comment-edit.ts`)                 | served under a live delegation, on its own task, on comments its own actor wrote for the person this delegation acts for (`on_behalf_of`, `serveCommentChange`)                        |
| `task.propose`                             | `proposeOnTask` (`commands/tasks-propose.ts`)                                             | refused `DELEGATION_EXCLUDES_OPERATION`                                                                                                                                                |
| `task.decide`                              | `decideOnGate` (`commands/tasks-decide.ts`)                                               | refused `DELEGATION_EXCLUDES_DECISION` (`authorise`, `decideAsAgent`)                                                                                                                  |
| `task.accept_plan`                         | `acceptPlanOnGate` (`commands/plan-accept.ts`)                                            | refused `DELEGATION_EXCLUDES_OPERATION`                                                                                                                                                |
| `task.pickup`                              | `pickupAsPerson` (`commands/tasks-pickup.ts`)                                             | served before a pickup (`BEFORE_PICKUP`, `serve`)                                                                                                                                      |
| `task.handback`                            | `handbackOwnLease` (`commands/tasks-handback.ts`)                                         | served under a live delegation (`serve`)                                                                                                                                               |
| `task.start`                               | `setState` (`commands/tasks-state.ts`)                                                    | refused `DELEGATION_EXCLUDES_OPERATION`                                                                                                                                                |
| `task.set_state`                           | `setStateById` (`commands/tasks-state.ts`)                                                | refused `DELEGATION_EXCLUDES_OPERATION`                                                                                                                                                |
| `task.duplicate`                           | `duplicateTask` (`commands/tasks-duplicate.ts`)                                           | refused `DELEGATION_EXCLUDES_OPERATION`                                                                                                                                                |
| `task.assign`                              | `writeOwnedFields` (`commands/tasks-state.ts`)                                            | served under a live delegation holding `assign`, on its own task, `assignee` only (MP-4-8; `assignTaskAsAgent`)                                                                        |
| `task.triage`                              | `writeOwnedFields` (`commands/tasks-state.ts`)                                            | refused `DELEGATION_EXCLUDES_INTAKE` (`runAgentCommand`)                                                                                                                               |
| `task.set_stage`                           | `writeOwnedFields` (`commands/tasks-state.ts`)                                            | refused `DELEGATION_EXCLUDES_OPERATION`                                                                                                                                                |
| `task.set_party`                           | `setParty` (`commands/tasks-party.ts`), then `writeOwnedFields`                           | refused `DELEGATION_EXCLUDES_OPERATION`                                                                                                                                                |
| `task.set_audience`                        | `writeOwnedFields` (`commands/tasks-state.ts`)                                            | refused `DELEGATION_EXCLUDES_OPERATION`                                                                                                                                                |
| `task.set_scores`                          | `setScores` (`commands/tasks-scores.ts`)                                                  | served under a live delegation, on its own task (`serve`)                                                                                                                              |
| `task.set_adhoc`                           | `setAdHoc` (`commands/tasks-adhoc.ts`)                                                    | served under a live delegation, on its own task (`serve`)                                                                                                                              |
| `task.set_category`                        | `setCategory` (`commands/tasks-category.ts`)                                              | served under a live delegation, on its own task (`serve`)                                                                                                                              |
| `task.share_with_client`                   | `shareWithClient` (`commands/tasks-client-access.ts`)                                     | refused `DELEGATION_EXCLUDES_OPERATION`                                                                                                                                                |
| `task.revoke_client_share`                 | `revokeClientShare` (`commands/tasks-client-access.ts`)                                   | refused `DELEGATION_EXCLUDES_OPERATION`                                                                                                                                                |
| `record.create`                            | `createRecord` (`commands/record-create.ts`)                                              | a person, a contact of the client in `clientRecordId`, or a tag on that client (#2928), under a live delegation for that client record; never a client                                 |
| `record.link`                              | `recordLink` (`commands/service-handlers.ts`)                                             | served under a live delegation for the client record in `recordId` (`contact-agent.ts`)                                                                                                |
| `record.unlink`                            | `recordUnlink` (`commands/service-handlers.ts`)                                           | served under a live delegation for the client record in `recordId` (`contact-agent.ts`)                                                                                                |
| `record.set_main_contact`                  | `recordSetMainContact` (`commands/contact-handlers.ts`)                                   | served under a live delegation for the client record in `recordId` (`contact-agent.ts`)                                                                                                |
| `questionnaire.answer`                     | `answerQuestionnaire` (`commands/questionnaire-answer.ts`)                                | refused `DELEGATION_EXCLUDES_OPERATION`: a client person's only, never an agent's                                                                                                      |
| `questionnaire.import`                     | `importQuestionnaire` (`commands/questionnaire-import.ts`)                                | refused `DELEGATION_EXCLUDES_OPERATION`: a person's under `questionnaire:manage`, never an agent's                                                                                     |
| `onboarding.start`                         | `startOnboarding` (`commands/onboarding.ts`)                                              | refused `DELEGATION_EXCLUDES_OPERATION`                                                                                                                                                |
| `onboarding.restart`                       | `restartOnboarding` (`commands/onboarding-restart.ts`)                                    | refused `DELEGATION_EXCLUDES_OPERATION`                                                                                                                                                |
| `onboarding.step_result`                   | `recordStepResult` (`commands/onboarding.ts`)                                             | served under a live delegation on the step's task (the row's `serve`, `writeStepResult`)                                                                                               |
| `task.reparent`                            | `reparentTask` (`commands/tasks-place.ts`)                                                | refused `DELEGATION_EXCLUDES_OPERATION`                                                                                                                                                |
| `task.move`                                | `moveTask` (`commands/tasks-place.ts`)                                                    | refused `DELEGATION_EXCLUDES_OPERATION`                                                                                                                                                |
| `task.rank`                                | `rankTask` (`commands/tasks-place.ts`)                                                    | refused `DELEGATION_EXCLUDES_OPERATION`                                                                                                                                                |
| `task.trash`                               | `trashTask` (`commands/tasks-trash.ts`)                                                   | refused `DELEGATION_EXCLUDES_OPERATION`                                                                                                                                                |
| `task.delete`                              | `deleteTask` (`commands/tasks-delete.ts`)                                                 | refused `DELEGATION_EXCLUDES_OPERATION`                                                                                                                                                |
| `task.restore`                             | `restoreTasks` (`commands/tasks-trash.ts`)                                                | refused `DELEGATION_EXCLUDES_OPERATION`                                                                                                                                                |
| `task.purge`                               | `purgeTasks`, window read by `retentionWindowDays` (`commands/tasks-trash.ts`)            | refused `DELEGATION_EXCLUDES_OPERATION`                                                                                                                                                |
| `task.read`                                | `readTaskDetail`, or `readSharedTask` for a reader who is not internal (`reads/tasks.ts`) | served under a live delegation (`serve`)                                                                                                                                               |
| `task.board`                               | `readBoard` (`reads/tasks.ts`)                                                            | refused `DELEGATION_EXCLUDES_OPERATION`                                                                                                                                                |
| `task.queue`                               | `readQueue` (`reads/queue.ts`)                                                            | served before a pickup (`BEFORE_PICKUP`, `serve`)                                                                                                                                      |
| `person.list`                              | `listPeople` (`reads/people.ts`)                                                          | refused `DELEGATION_EXCLUDES_OPERATION`                                                                                                                                                |
| `preset.plan`                              | `planPresetSync` (`records/preset-plan.ts`)                                               | refused `DELEGATION_EXCLUDES_OPERATION`                                                                                                                                                |
| `settings.read`                            | `readSettings` (`reads/settings.ts`)                                                      | refused `DELEGATION_EXCLUDES_OPERATION`                                                                                                                                                |
| `session.capabilities`                     | `readCapabilities` (`reads/capabilities.ts`)                                              | served under a live delegation (`authorise`, `capabilitiesOf`)                                                                                                                         |
| `settings.set_four_eyes_threshold`         | `setBusinessSetting` (`commands/settings-write.ts`)                                       | refused `DELEGATION_EXCLUDES_OPERATION`                                                                                                                                                |
| `settings.set_client_sign_off`             | `setBusinessSetting` (`commands/settings-write.ts`)                                       | refused `DELEGATION_EXCLUDES_OPERATION`                                                                                                                                                |
| `secret.list`                              | `listCustodySecrets` (`reads/custody.ts`)                                                 | refused `DELEGATION_EXCLUDES_OPERATION`                                                                                                                                                |
| `secret.set`                               | `setCustodySecret` (`commands/custody-secrets.ts`)                                        | refused `DELEGATION_EXCLUDES_OPERATION`                                                                                                                                                |
| `secret.clear`                             | `clearCustodySecret` (`commands/custody-secrets.ts`)                                      | refused `DELEGATION_EXCLUDES_OPERATION`                                                                                                                                                |
| `connection.fleet`                         | `readConnectionFleet` (`reads/connections.ts`)                                            | refused `DELEGATION_EXCLUDES_OPERATION`                                                                                                                                                |
| `connection.graduation`                    | `readConnectionGraduation` (`reads/graduation.ts`)                                        | refused `DELEGATION_EXCLUDES_OPERATION`                                                                                                                                                |
| `finance.skill_costs`                      | `readSkillCosts` (`reads/costs.ts`)                                                       | refused `DELEGATION_EXCLUDES_OPERATION`                                                                                                                                                |
| `finance.agent_costs`                      | `readAgentCosts` (`reads/agent-costs.ts`)                                                 | refused `DELEGATION_EXCLUDES_OPERATION`                                                                                                                                                |
| `connector.repair`                         | `startConnectorRepair` (`commands/connector-repair.ts`)                                   | refused `DELEGATION_EXCLUDES_OPERATION`                                                                                                                                                |
| `mandate.file`                             | `fileMandate` (`commands/mandates.ts`)                                                    | refused `DELEGATION_EXCLUDES_OPERATION`                                                                                                                                                |
| `mandate.revoke`                           | `revokeStandingMandate` (`commands/mandates.ts`)                                          | refused `DELEGATION_EXCLUDES_OPERATION`                                                                                                                                                |
| `graduation.promote`                       | `promoteClass` (`commands/mandates.ts`)                                                   | refused `DELEGATION_EXCLUDES_OPERATION`                                                                                                                                                |
| `graduation.demote`                        | `demoteClass` (`commands/mandates.ts`)                                                    | refused `DELEGATION_EXCLUDES_OPERATION`                                                                                                                                                |
| `connection.signal`                        | `readConnectionSignal` (`reads/signal.ts`)                                                | refused `DELEGATION_EXCLUDES_OPERATION`                                                                                                                                                |
| `time.start`                               | `startTime` (`commands/tasks-time.ts`)                                                    | refused `DELEGATION_EXCLUDES_OPERATION`                                                                                                                                                |
| `time.stop`                                | `stopTime` (`commands/tasks-time.ts`)                                                     | refused `DELEGATION_EXCLUDES_OPERATION`                                                                                                                                                |
| `time.log`                                 | `logTimeEntry` (`commands/tasks-time.ts`)                                                 | refused `DELEGATION_EXCLUDES_OPERATION`                                                                                                                                                |
| `time.set_note`                            | `setEntryNote` (`commands/tasks-time.ts`)                                                 | refused `DELEGATION_EXCLUDES_OPERATION`                                                                                                                                                |
| `time.delete`                              | `deleteEntry` (`commands/tasks-time.ts`)                                                  | refused `DELEGATION_EXCLUDES_OPERATION`                                                                                                                                                |
| `tag.create`                               | `createTagNamed` (`commands/tasks-tags.ts`)                                               | refused `DELEGATION_EXCLUDES_OPERATION`                                                                                                                                                |
| `tag.archive`, `tag.unarchive`             | `/tag/archive`, `/tag/unarchive`                                                          | `operationId`, `tagId`                                                                                                                                                                 | `SCOPE_NOT_GRANTED` 403 without `tag:manage` across the business (a person's key: no agent route), `NOT_FOUND` 404 naming `tagId` for a tag not in this business, `TAG_ARCHIVED` 409 naming `tagId` when archiving an archived tag, `TAG_NOT_ARCHIVED` 409 naming `tagId` when unarchiving a live one; the answer's `detail` carries `tagId`. An archived tag leaves `tag.list` and no task takes it; tasks carrying it keep it (#2209) |
| `task.add_tag`                             | `addTagToTask` (`commands/tasks-tags.ts`)                                                 | refused `DELEGATION_EXCLUDES_OPERATION`                                                                                                                                                |
| `task.remove_tag`                          | `removeTagFromTask` (`commands/tasks-tags.ts`)                                            | refused `DELEGATION_EXCLUDES_OPERATION`                                                                                                                                                |
| `tag.list`                                 | `listTags` (`core-records/src/tasks/tags.ts`)                                             | refused `DELEGATION_EXCLUDES_OPERATION`                                                                                                                                                |
| `task.todos`                               | `readTodos` (`reads/todos.ts`)                                                            | refused `DELEGATION_EXCLUDES_OPERATION`                                                                                                                                                |
| ----------------------------------         | ----------------------------------------------------------------------------------------- | -----------------------------------------------------------------------------------------------                                                                                        |
| `task.ledger`                              | `readLedger` (`reads/ledger.ts`)                                                          | refused `DELEGATION_EXCLUDES_OPERATION`                                                                                                                                                |
| `task.search`                              | `searchTasks` (`reads/search.ts`)                                                         | refused `DELEGATION_EXCLUDES_OPERATION`                                                                                                                                                |
| `team.list`                                | `listTeam` (`reads/people.ts`)                                                            | refused `DELEGATION_EXCLUDES_OPERATION`                                                                                                                                                |
| `chat.send_direct`                         | `sendDirect` (`commands/chat.ts`)                                                         | refused `DELEGATION_EXCLUDES_OPERATION`                                                                                                                                                |
| `chat.mark_read`                           | `markOwnRead` (`commands/chat.ts`)                                                        | refused `DELEGATION_EXCLUDES_OPERATION`                                                                                                                                                |
| `task.mark_read`                           | `markTaskRead` (`commands/read-marks.ts`)                                                 | refused `DELEGATION_EXCLUDES_OPERATION`                                                                                                                                                |
| `task.unread`                              | `readUnreadTasks` (`reads/task-unread.ts`)                                                | refused `DELEGATION_EXCLUDES_OPERATION`                                                                                                                                                |
| `inbox.mark_read`                          | `markEntriesRead` (`commands/read-marks.ts`)                                              | refused `DELEGATION_EXCLUDES_OPERATION`                                                                                                                                                |
| `chat.start_group`                         | `startGroupConversation` (`commands/chat-groups.ts`)                                      | refused `DELEGATION_EXCLUDES_OPERATION`                                                                                                                                                |
| `chat.send_group`                          | `sendGroupMessage` (`commands/chat-groups.ts`)                                            | refused `DELEGATION_EXCLUDES_OPERATION`                                                                                                                                                |
| `chat.rename_group`                        | `renameGroupConversation` (`commands/chat-groups.ts`)                                     | refused `DELEGATION_EXCLUDES_OPERATION`                                                                                                                                                |
| `chat.change_members`                      | `changeGroupConversationMembers` (`commands/chat-groups.ts`)                              | refused `DELEGATION_EXCLUDES_OPERATION`                                                                                                                                                |
| `chat.leave`                               | `leaveGroupConversation` (`commands/chat-groups.ts`)                                      | refused `DELEGATION_EXCLUDES_OPERATION`                                                                                                                                                |
| `chat.channels`                            | `/chat/channels`                                                                          | `{}`                                                                                                                                                                                   | Staff with `chat:comment` discover only live channels in their business. Answers `{ ok: true, channels: [{ conversationId, name, about, memberCount, joined }] }`; no messages or member identifiers.                                                                                                                                                                                                                                   |
| `chat.join`                                | `/chat/join`                                                                              | `operationId`, `conversationId`                                                                                                                                                        | Adds only the caller to an open channel under `chat:comment`. Private groups, direct conversations and foreign channels are `NOT_FOUND`. Current members keep their join boundary; rejoining starts a fresh window. Answers `{ recordId: conversationId, detail: { conversationId } }`.                                                                                                                                                 |
| `chat.conversations`                       | `readChatConversations` (`reads/chat.ts`)                                                 | refused `DELEGATION_EXCLUDES_OPERATION`                                                                                                                                                |
| `chat.messages`                            | `readChatMessages` (`reads/chat.ts`)                                                      | refused `DELEGATION_EXCLUDES_OPERATION`                                                                                                                                                |
| `session.person`                           | `readOwnName` (`reads/people.ts`)                                                         | refused `DELEGATION_EXCLUDES_OPERATION`                                                                                                                                                |
| `session.portal`                           | `portalOf` (`reads/session-portal.ts`)                                                    | refused `DELEGATION_EXCLUDES_OPERATION`                                                                                                                                                |
| `session.end`                              | `endOwnSession` (`commands/session-end.ts`)                                               | refused `DELEGATION_EXCLUDES_OPERATION`                                                                                                                                                |
| `settings.set_money_step_up`               | `setBusinessSetting` (`commands/settings-write.ts`)                                       | refused `DELEGATION_EXCLUDES_OPERATION`                                                                                                                                                |
| `settings.set_conversation_window`         | `setBusinessSetting` (`commands/settings-write.ts`)                                       | refused `DELEGATION_EXCLUDES_OPERATION`                                                                                                                                                |
| `settings.set_retention_window`            | `setBusinessSetting` (`commands/settings-write.ts`)                                       | refused `DELEGATION_EXCLUDES_OPERATION`                                                                                                                                                |

| `automation.registry` | `readAutomationRegistry` (`reads/automations.ts`) | refused `DELEGATION_EXCLUDES_OPERATION` |
| `automation.history` | `readAutomationHistory` (`reads/automations.ts`) | refused `DELEGATION_EXCLUDES_OPERATION` |
| `activation.change` | `changeActivationAsPerson` (`commands/automations.ts`) | refused `DELEGATION_EXCLUDES_OPERATION` |
| `definition.release` | `releaseDefinitionVersion` (`commands/automations.ts`) | refused `DELEGATION_EXCLUDES_OPERATION` |
| `activation.adopt` | `adoptActivationVersion` (`commands/automation-approvals.ts`) | refused `DELEGATION_EXCLUDES_OPERATION` |
| `activation.roll_back` | `rollBackActivation` (`commands/automation-approvals.ts`) | refused `DELEGATION_EXCLUDES_OPERATION` |
| `activation.turn_off` | `turnOffActivationAsPerson` (`commands/automation-approvals.ts`) | refused `DELEGATION_EXCLUDES_OPERATION` |
| `approval.revoke` | `revokeStandingApproval` (`commands/automation-approvals.ts`) | refused `DELEGATION_EXCLUDES_OPERATION` |
"Served under a live delegation" means an agent call with no credential is
refused `DELEGATION_EXCLUDES_OPERATION` (see "The agent's own entry point").

## The cap's currency

`task.read` carries `capCurrency`: the currency of the cap an approval on the
task would draw on, which is the open envelope's cap, or the business's cap
before the task has an envelope. `task.propose` refuses a proposal in another
currency with `PROPOSAL_SCOPE_EXCEEDED` and `task.decide` a version in another
with `CAP_BINDING_MISMATCH`, so a client offers this currency and no list of
its own. It is `null` when the business has no cap. It is read inside the task
read, so a caller refused the task is told nothing about the cap
(`tests/api/cq-7.test.ts`).

## The derived rank

`task.read` carries `rank`: `number` (the task's #N), `score` and `calc`, the
line drawn under it (R70, MP-4-9). It is worked out at read and never stored.
The score is impact × confidence × ease × priority weight × age boost, rounded
half up in exact integers; a task missing a mark has `number` and `score` null
and a `calc` naming the missing marks. `number` is the task's place among the
open tasks the reader's read grants reach (`readableRecordIds`, inside the
query), so a task the reader cannot see never moves it; on the agent prefix the
pool is the agent's one delegated task. A reader outside the business gets the
shared view, which has no rank. No business names priority stages and no task
has a start date yet, so every task takes a weight of 1 and no age boost, and
the line prints both as 1 (`reads/rank.ts`, `tests/reads/task-rank.test.ts`).

## The Ad hoc mark

`task.read` carries `adHoc`: true when the task is marked ad hoc through
`task.set_adhoc` (MP-4-10, CS-4.9), false when it is not or was never marked.
Billing reads it, and a new time entry on the task takes the same mark in
its own insert (`core-records/src/tasks/time.ts`), the value
`adHocDefault` (`reads/tasks.ts`) reads, so the timer and the page cannot
disagree. The shared view carries no `adHoc`.

## Time tracking

`task.read` carries `time` (MP-4-6): the reader's own live entries on the
task, newest first, their running timer on it or null, and `totalMinutes`,
every person's finished minutes on the task as one number. Another person's
entries are never sent (RS-VAULT-9: a person sees their own time, never a
leaderboard). An agent is sent `time: null`, and the shared view carries none.

`time.rollup` is what the time section and its burn bar draw: `actualMinutes`
and `estimateMinutes` for the task plus every subtask under it, at every
level, each counted once. It is one query (`timeFor`, `reads/tasks.ts`) that
walks down by the board's own readable-task condition. A subtask the reader
may not read, or one in the bin, ends its branch, so nothing under it is
counted, as on the board. `estimateMinutes` is null when no task counted has
an estimate. `totalMinutes` and the task's own `estimateMinutes` stay the
task's alone. `tests/reads/task-subtask-totals.test.ts` holds this.

The owner's decisions Q76 and Q77 (22 December 2026) make one exception.
`time.othersWorking` names the other people timing the task now, the reader
never among them. A staff reader is sent each person's name alone, with no
start, elapsed time or total. An owner or admin of the business is also sent
each `startedAt`. Agents, the shared view and anyone outside the business are
sent none of it. A start or stop invalidates the task's live topic; the message
carries no time and no person.

The owner's decision Q77 (22 December 2026) adds `time.team` for an owner or
admin of the business alone: who is timing what now, each running entry on a
task they may read, with the person, the task and the start. Anyone else is
refused it, an external client with `NOT_FOUND`. A start or stop tells each
active owner and admin of the business on their own `account` live topic; the
message carries no time and no person, and staff are told nothing.

The five `time.*` commands take `time:write`, asked of the business, and
`time.start` and `time.log` then ask `task:read` on the task
they name. None names a
revision: an entry is a row beside the task. The entry is always the
caller's own. A person has one running timer (a partial unique index, so
two starts at once leave one). `time.stop` stops only the caller's timer on
the task it names: it is the one stop-and-log step every closing surface
calls (R77), and it logs the elapsed minutes rounded up, never fewer than
one. A running entry is stopped before it can be deleted. Each is audited
under its own name (`time entry started`, `time entry created`,
`time entry note changed`, `time entry deleted`), with no subject record
and `recordId: null` in the answer, so no time event is in a task's
`history` or in `task.ledger`: those name who acted and when, which would
be another person's time. No agent reaches them yet, although the key
catalogue allows `time:write` inside a delegation.

`time.stop` may stop the caller's own timer after task-read loss. The receipt has
only the entry ID and minutes, with no task content. Optional `expectedEntryId` is
the running entry's UUID. Absent, ended or mismatched entries return masked
`NOT_FOUND`, revealing no other entry. Replay precedes the guard and returns the
original committed receipt even after a replacement starts. New browser Stops require
an authoritative entry UUID before dispatch and retry the original payload
and operation ID unchanged. CLI and API JSON accept the same operand. Omitting it
keeps legacy task-only behaviour and can stop a replacement on retry. Never add it
to an already-sent unknown operation, because that changes the payload digest.

## The description and the agent brief

`task.read` carries `description` and `agentBrief` (MP-4-7, CS-4.23, CS-4.24),
each null when none is written. Both are task text written through
`task.update` under `task:write`; `agent_brief` is a field of its own
(migration 0076), unslotted and internal like the description, so the shared
view carries neither. The audit row names `task.update`; the fields changed
are the result's `changed` list, which the register stores in the same
transaction.

That list, and the audit row's `field_changes` (`{ "version": 1, "keys": [...] }`,
P20), name the fields the write actually changed, compared in the database
before and after the update: a field sent with its current value is not in
it, and an update that changes nothing answers `changed: []`. Only names are
kept, never a value. Since P21 every command that owns a task field
(`FIELD_WRITES` in `outcome.ts`, the same list as the column's constraint)
records them on its applied event; `task.cancel` and `task.restart` write no
task field and record `[]`. A null `field_changes` means unknown: every event
written before P20 or P21, and every command outside that list. An agent writes the two on its own delegated task through
`task.update` (`updateTaskAsAgent`), and with them the name, the due date,
the estimate and the page link, which MP-4-8's and MP-4-12's Permissions tables give it
"inside its delegation"; each is still held to the delegation's `task:write`
and to the task's own field rules. Any other field in the body is refused
`SCOPE_NOT_GRANTED`, naming it, and nothing is written. Its `task.assign`
(`assignTaskAsAgent`) sets only the assignee of its own task, and only under a
delegation holding `assign`: a pickup's delegation carries read, comment and
write, so that one is refused `DELEGATION_OUT_OF_PURPOSE`, and the delegate is
refused `SCOPE_NOT_GRANTED` by name.

`task.read` also carries `pageLink` (MP-4-12, CS-4.22): the in-product address
the task is about, its path and hash, or null. It is `page_link` (migration
0079), unslotted and internal, written through `task.update` under
`task:write` and audited as that command. `task.create` and `task.update`
keep only an address inside the product (`isInProductLink`, core-wire): one
`/` first, no `//` or `/\` host, no backslash, whitespace or control
character, at most 2,048 characters. Anything else is refused
`FIELD_VALUE_INVALID`, naming `page_link`, and nothing is written. The web
applies the same rule before drawing a stored link as a door.

`task.read` also carries `estimateMinutes` (MP-4-8, CS-4.14): the time the
burn bar and time logged measure against, in whole minutes, or null when not
set. It is `estimated_minutes` (migration 0080), numeric, unslotted, generic
and internal, as the fixed-slots contract classifies it, written through
`task.update` under `task:write` and audited as that command; an agent writes
it on its own delegated task. `task.create` and `task.update` keep only whole
minutes from 0 to 1,000,000: another number is refused `FIELD_VALUE_INVALID`
naming `estimated_minutes`, another kind naming `estimated_minutes=numeric`,
and nothing is written.

`task.read` also carries `category` (MP-4-8, CS-4.16, DP-23): the task's work
label as the id of one of the nine `TASK_CATEGORIES`
(`core-wire/task-categories.ts`), or null for none. It is `category` (migration 0084), text, unslotted, internal,
owned by `task.set_category` under `task:write` and audited as that command
(the tracked action `task.category changed`); an agent sets it on its own
delegated task. Any value but a catalogue id or null is refused
`FIELD_VALUE_INVALID` naming `category` and nothing is written. A category is
a label only (R76): the command writes the one field and reaches no grant,
delegation or scope (`MP-4-8 category leaves agent scope`). The shared view
carries no `category`.

## The conversation

`task.read`'s comments each carry `parent` and `signal` (MP-4-5, R42,
DT-19). A reply names the top-level message it sits under, one level deep,
on the same task and in that message's audience (`task.comment` with
`parentId`), so a client is only ever shown the id of a client message. A
top-level client message's `signal` is `owed` when one of the client's
people wrote it and nobody on the team has replied to it, `not_acknowledged`
when the team wrote it and none of the client's people has replied, and
`answered` once the other side replies; a general message on the Client tab
answers nothing. Seen waits on a client read receipt, which the portal
records. Internal notes and replies carry `null`. Authors rewrite and delete
their own messages and replies through `task.edit_comment` and
`task.delete_comment`; a deleted comment leaves every read and its replies
stay. An internal reader's comments also carry `own`, true where the
reader's own actor wrote it, so the page draws the edit and delete controls
on those rows only; the two commands check the author again, and an agent's
change asks its delegation and covering grant again once the comment is
locked. `task.edit_comment` takes `mentions` as `task.comment` does (#4061): a
person this message has not told yet gets one item, and is judged as for a new
message; one told before gets no second, read or not. An unread mention whose
person is neither listed nor still named by an `@name` in the new words is
withdrawn. Without `mentions` no item moves.

For the agent bundles, `readConversation` (`reads/task-conversation.ts`) reads a
task's thread at three detail levels in one statement each: `brief` (the
counts and the last message), `standard` (the counts and the last twenty)
and `full` (the whole thread). A reader outside the business gets the client
messages alone, no internal count, and each message in the fields the
catalogue marks `shared`.

## Client access

`task.read` carries `clientAccess` (MP-4-10, CS-4.10, R45): true exactly when
someone outside the business's membership holds a live read share on the
task (`outsideHolders`, `reads/tasks.ts`). Nothing is stored beside the
grants. `task.share_with_client` shares the task, for reading, with the
client's existing people: each person outside the membership standing on
the task's client through a live party-scoped `task:read` grant. It enrols
and invites no one, and a client nobody stands on is refused rather than
shared with nobody. `task.revoke_client_share` withdraws every live read
share held outside the membership, so a task whose client changed after it
was shared is not left visible to the old client's people. Both take
`access:share`, which an agent never holds, and each is audited under its
own name (`share grant created`, `share grant revoked`). The shared view
carries no `clientAccess`.

## The board on a task

`task.read` carries `board` (MP-4-1, CS-4.38), the board the task sits on as
its page's crumb reads it: null when it sits on none, `{ readable: true, id,
title }` when the reader may read that board, and `{ readable: false }`
otherwise (`reads/board-crumb.ts`). The id goes only where the title goes;
the dock panel's Project select marks the task's board by it (MP-4-8). A board is a task, so the check is the
single-record `task:read` check `task.read` makes, asked of the id in the
`board` slot before the board row is read; a reader refused it is told only
that there is a board. The title is read from the board's own row at every
read, filtered by the business, so a slot naming another business's record
reads as no board. An agent's pool is its one task, so an agent always gets
`{ readable: false }`. The shared view carries no `board`.

`task.read` also carries `stage`, the stage as `task.set_stage` stored it
(null for none), and `clientSet`, true when the task is put under a client
(`task.set_party`), for the task page's facts band (MP-4-2). Both are the
task's own record; the shared view carries neither.

A member's `task.read` also carries `client`, the client the task is under by
id (null for none, and null for a client the reader's grants do not reach:
`client.list`'s rule, a grant across the business or one on that client, so a
reader held to client B and shared one of client A's tasks reads `client: null`
beside `clientSet: true`, CS-4.12), and `hasContent`, true once the task has
content, the answer S0-5's lock gives `task.set_party` (`CLIENT_LOCKED`), for the dock
panel's Client field (MP-4-8). Both are read in `commands/task-content.ts`,
the lock's own module, so the field and the lock agree. The client's name is
never sent here: it is `client.list`'s, filtered by the reader's grants. An
agent's detail and the shared view carry neither.

`task.read` carries `steps`, the task's subtasks (MP-4-4): each is a full
task whose `parent` is this one, read with the parent in one query
(`readTaskFamily`) in the order they were added, and each is sent only when
the reader's own grants reach it, so a record-scoped reader of the parent is
not told a step they may not read exists. A step carries its `id`, `key`,
`title`, `state`, `done` (the completed category), `archived` (when and why it
left the count without being done, or null), `awaitingApproval` (a gate on
its live version is pending and not expired, asked only of the steps sent,
`awaitingApproval` in `reads/awaiting.ts`), `assignee` and `revision`. An
agent reads under its one task and is sent no steps. The shared view carries
none.

Completing a task marks each unfinished live subtask archived (MP-4-15):
`task.complete` writes `archived_at` and `archived_why` ("The parent task
was completed.") on every direct subtask not completed, cancelled or already
archived, and leaves each one's state as it was; `task.reopen` removes the
mark from exactly the subtasks that completion archived. Both run in the
transition's own transaction, after the subtasks are locked and the caller is
asked `task:write` on each (a business-wide writer once): the first out of
reach refuses the whole transition, and nothing is written. An archived step
is out of the Team count and takes no rank number.

A subtask carries its parent's client. `task.create` with a `parentId` copies
the parent's client onto the new task; `task.set_party` on a subtask naming any
other client, and `task.reparent` under a parent whose client differs from the
task's own, are refused `PLACEMENT_IS_DERIVED` naming `client`; a client set
on a task carries down its live subtree in the same transaction, each
descendant asked `task:share` at its own scope first.

## Proposal projection

`task.read` carries every proposal on the task under `proposals`, newest
lineage first. It is on the detail rather than behind a read of its own because
a page that showed the evidence and then fetched the version separately could
offer a decision on a version it never displayed, and the exact version is the
whole of what `decide` compares.

Each version carries `checks`: the checks its run recorded through
`task.check` under the run's lease, oldest first, each with its `outcome` and
the lease holder as `performedByActorId` (MP-6-1, CS-16.3; `run_checks`,
migration 0091). They are read in the same snapshot as the rest.

Each lineage carries `scopes`: what each lease its runs took was allowed to
touch, oldest first (MP-6-4, CS-6.1). A scope is the lease's own delegation,
the one the broker set at pickup (R71), so nothing a person edits on the task
reaches it (R76): its `purpose`, the one resource it was minted for (`scope`),
its `collections` and `actions`, `grantedAt`, `expiresAt`, a `state` of
`live`, `expired`, `revoked` or `settled`, the `delegatePersonId` whose grants
are its ceiling, and `grants`, the live grants of that person it draws on now:
business-wide ones and ones on this task's record, never a grant on another
record. A lease a person holds has `delegation: null`. It is read in the same
snapshot as the rest (`reads/run-scopes.ts`).

`gate.pending` is the one awaiting-review read (MP-6-1, TR-P-14): every gate
still waiting on a person, on a live lineage's current version, on a task not
in the trash, before its deadline on the database's clock. It is filtered by
the caller's `decide` on tasks (`gate:decide`) inside the statement that reads
the gates (`coveredScopes`, `authority/grants.ts`), so a record-scoped decider
sees only its own records' gates, and a caller holding no `decide` anywhere is
refused `SCOPE_NOT_GRANTED` 403 rather than answered with an empty list
(`reads/awaiting-review.ts`; `tests/api/mp-6-1-isolation.test.ts`).

`task.bin` (#2346) is the deleted tasks a person may restore, newest first, at
most 100 with `more` saying whether older ones lie past them. Each row is one
delete at the task the person deleted (a subtask deleted with its parent has no
row of its own): `batchId`, which `task.restore` takes, `taskId`, `key`,
`title`, `deletedAt` and `deletedBy`, the deleter's name. It asks `decide` on
tasks, `task.delete`'s grant, inside the statement as `gate.pending` does: a
record-scoped decider sees only the deletes of its own records, and a caller
holding no `decide` is refused `SCOPE_NOT_GRANTED` 403. It is staff's: an
outside party is answered `NOT_FOUND`, as the ledger answers them. No agent
route (`reads/bin.ts`; `tests/acceptance/task-bin.test.ts`). The Tasks page
draws it as its Deleted tab, with Restore on each row.

`definition.attribution` (AW-04) is attribution across runs, by an
instruction file's digest (`{ digest }`, 64 lowercase hex, else
`FIELD_VALUE_INVALID` naming `digest`): the runs whose read ledger holds the
file, entry and non-entry reads alike, each with its task, the paths it read
the file at, whether it was the entry, and the operations its model calls
reached (a refused call reached nothing), and the union of those operations.
It is pre-review: the answer and every run in it carry `label: 'pre-review'`;
it may floor a declaration of reach and nothing else, and no evaluation set,
promotion input or conformance claim takes it (the deps cruise rule
`pre-review-attribution-stays-in-its-read` holds the module to its catalogue
row). It is the team's: a reader outside the team, or one holding no `read` on
tasks, is refused `SCOPE_NOT_GRANTED` 403; each run is filtered by the
caller's task `read` inside the statement, as `gate.pending` filters by
`decide`, and a trashed task's runs are not listed. No agent route
(`reads/attribution.ts`; `tests/runtime/aw-04-attribution.test.ts`).

`trace.read` (AW-13 readers) is a task's runs' diagnostic trace (`{ recordId }`):
each run event as the export sends it, less the two ids only the exporter's
key derives (stage, sequence, start and duration in whole milliseconds, a
bounded error code, the transform version), with its run and whether it is
behind the export's cursor; at most 1,000, `complete` saying whether that
reached the end. It asks `operations:read` (the owner and administrators by
install default, never a member, never an agent) at the task's record scope;
a holder without `read` on the task, a task of another business and a trashed
one are `NOT_FOUND`, and a member without the key `SCOPE_NOT_GRANTED`. No agent
route (`tests/runtime/aw-13-readers.test.ts`; [RUNTIME.md](RUNTIME.md#the-diagnostic-trace-export)).

A `task.read` answer's gate states, decisions and reservations come from one
database snapshot. `readTaskProposals` (`reads/proposals.ts`) takes the
versions, gates and reservations in the same statement that reads the decision
chain (`readVerifiedProjection`, `reads/verified-decisions.ts`), so one answer
never shows a gate `pending` beside its own verified decision.
`tests/reads/projection-snapshot.test.ts` and
`tests/surfaces/proposal-snapshot.test.tsx` hold the relation and the controls
the web draws from it.

```ts
proposals: {
  lineageId: string;
  state: string;                       // live, rejected, cancelled
  versions: {                          // newest first; the head is the live one
    versionId: string;                 // what task.decide takes
    version: number;
    purpose: string;
    maximumMinor: number;
    currency: string;
    payloadDigest: string;
    payload: unknown;
    supersededAt: string | null;
    runId: string | null;
    startedAt: string | null;          // the run's first claim (MP-6-2)
    endedAt: string | null;            // a hand-back with no claim after it
    tokenUnits: number | null;         // the run's model calls' units (0098)
    pins: { kind; path; digest; size; readAt; definitionVersionId; pinnedAt }[]; // pinned at run start (0086)
    reads: { sequence; path; digest; size; readAt; isEntry }[];  // the run's read ledger (0086)
    evidence: { id; renderer; digest; body } | null;
    gate: { id; state; round; expiresAt; expired; payloadDigest } | null;
  }[];
  decisions: {                         // the chain as stored, oldest first
    id; seq; decision; round; decidedByPersonId; decidedAt;
    signingKeyId; signature; prevHash; hash;
    linkVersion: 1 | 2 | 3;            // the signed payload format
    signedFields: string[];            // the item fields the signature covers
  }[];
  reservations: {
    id; envelopeId;                    // the envelope it holds against (MP-6-5)
    runId;                             // the run it holds for: one per-run row
    state; heldMinor; actualMinor; classifiedCause; leaseId;
    lease: { id; fence; state; expiresAt; holderActorId } | null;
    attempt: { id; state; dispatchMarker; observed; dropCause; outcome } | null;
  }[];
}[]
```

`task.read` also carries `ledger`, the task's token ledger (MP-6-5), taken in
the same statement as the proposals so an envelope and the reservations
beside it are one snapshot:

```
ledger: {
  envelopes: {                         // the open one first, then closed, newest first
    id; state: 'open' | 'closed';
    maximumMinor;                      // the allowance
    heldMinor; actualMinor;            // held and spent against it
    currency; openedAt; closedAt;
    openedBy: { versionId } | null;    // the approval whose reservation opened it
    cap: { key; limitMinor; currency };// the cap it draws on
  }[];                                 // empty before any approval
  stops: {                             // AW-05's asks on the task's runs, oldest first
    askId; runId; number; kind: 'stop' | 'consolidated';
    ceilingMinor; spentMinor; currency; raisedAt;
    answer: 'top_up' | 'end' | null;
    awaitingSecond: { amountMinor } | null;
  }[];
  states: {                            // MP-6-2: each run's kept versions, newest first
    runId; version; knowledge: string[]; unknowns: string[];
    revisedBy: { actorId }; revisedAt;
  }[];
}
```

The per-run rows are the proposals' reservations: each names its envelope, and
the held reservations and the spent ones add up to its `heldMinor` and
`actualMinor`. It is read only and adds no audit event beyond the read's own.
It names the business's cap and its limit, so only an internal reader is shown
it: an agent's `task.read` answers `ledger: null` (I09).
The stops and the states are read through a run on this task in this
business, so nothing of another task's runs is read; the states are the
writer's text (`run.revise_state`), for a page to show as text.
The task page's Agent pane draws it as the token panel (DS-TASK-9): the
current envelope (the open one, else the newest closed), its reservations as
the per-run rows by `runId`, and the skills and data source its opening
version's stored evidence names (`skills`, `dataSource { label, href }`).

Three things about the shape matter. First, `gate.expired` is the
server's answer, so a client with a skewed clock cannot disagree with the
gate about whether it may still be decided. The owner decision of 23 September
2026 governs it: show expired on read and preserve the stored record
([RUNTIME.md](RUNTIME.md#why-a-lapsed-gate-reads-expired-but-stays-pending)).

- A gate stored `pending` whose `expiresAt` is at or before the database's
  `now()` reads `state: 'expired'`, `expired: true`. The row itself stays
  `pending`, and `task.decide` on it still answers `GATE_EXPIRED` 410.
- The boundary is inclusive, the same `expires_at <= now()` as that refusal.
- A decided gate (approved, rejected, changes-requested or superseded) reads
  its stored `state` and `expired: false` whatever the clock says.

Second, the decision links are the stored rows, hash and all, and `task.read`
verifies every decision it returns before it answers
(`reads/verified-decisions.ts`). It walks the business's decision chain from
genesis to the newest returned decision, recomputes each payload digest from the
stored JSON, and checks the signature and link hash with the deployment key,
resolved by each row's `signing_key_id` (today the resolver's one entry is the
configured `GATE_SIGNING_KEY_ID`; `configuredKeys`, `reads/proposals.ts`). It
then compares each shown or linked column with the row's signed payload. A read
also fails when the gates and lineages record a decision the chain lacks: a
decided gate with no decision, a gate-rejected lineage with no rejection, or a
round its requested changes do not account for. The values handed back are the
stored ones, never recomputed ones, and stored rows are never altered, because a
tampered row is the evidence. Third, the evidence pack is the renderer's output
as stored, never re-rendered on read. Evidence that changed between the
decision and the display is the one thing a gate cannot survive.

**A read whose decisions do not verify is a fault, not a refusal.** It answers
`DECISION_INTEGRITY` 500 with fixed words, no stored value and no `refused`
flag: `{ code, names: [], fixes }` (`ReadIntegrityFault`, `reads/dispatch.ts`).
An unknown key id or no key configured fails the same way. Retrying gives the
same answer. No audit row survives the failed read, because the transaction
rolls back with it, and the server log carries where the chain broke. The real
server lets the fault answer as itself through `server.onError` in
`composeApi` (`apps/api/server.ts`). `tests/api/server-onerror.test.ts` proves
it answers 500, not 503 `SERVICE_UNAVAILABLE`, twice: in process through
`composeApi`, and over the socket with `server.ts` started as its own process
when `SURFACE_API_PORT` names a spare port.

**Each decision item says what its signature covers.** The signed format is
`link` inside the signed payload, not a column, so changing it breaks the
signature; absent is v1 (`linkVersionOf`, `core-runtime/src/signing.ts`).

- v1, before 23 September 2026, signs the gate, version, decision, person,
  note and evidence digest. v2 adds `link: 2`. Both list `decision`,
  `decidedByPersonId` and `signingKeyId` in `signedFields`.
- v3, from 23 September 2026, also signs the decision id, seq, previous link
  hash, lineage, round, acting actor, `decided_at` and signing key id, and lists
  `id`, `seq`, `decision`, `round`, `decidedByPersonId`, `decidedAt`,
  `signingKeyId` and `prevHash` (`SIGNED_FIELDS`, `reads/proposals.ts`).
- Gate, version, decision, person and evidence are compared on every format,
  and on v3 every signed field is too. Any difference is `DECISION_INTEGRITY`.
- The shown `decidedAt` is millisecond ISO. The signed value is the
  microsecond UTC text, `YYYY-MM-DDTHH:MM:SS.ffffffZ`.
- v1 and v2 rows are verified for what they signed, never rewritten, and shown
  with their `linkVersion`. Their round, time, lineage, acting actor, id,
  sequence and previous link are covered only by the unkeyed chain link.

`tests/reads/decision-integrity-read.test.ts` and
`tests/reads/decision-v3.test.ts` hold the read.

The proposals go to every reader of the detail: an internal reader on the
person prefix and the agent on its own task. The person prefix's `sharedTask`
answer for every other reader carries none (`reads/requests.ts`,
`SharedTaskView`). The projection carries no comment body and no field value
the catalogue classifies. It carries the proposal's own payload, which is what
the proposer put in it and what the decision was about, so a reader who may
see the task may see what somebody proposed doing to it.

## The agent's own entry point

`POST /api/a/b/:businessKey` + the same generated paths. It is a second entry
point onto the same surface. `/api/a/b/alpha/task/pickup` is the agent asking and
`/api/b/alpha/task/pickup` is a person asking, and neither can be mistaken for
the other by a proxy, a log reader or the server.

The command line ([CLI.md](CLI.md)) calls these same routes:
`/api/b/:businessKey` by default, and `/api/a/b/:businessKey` with `--agent`,
sending the delegation credential in `x-agent-delegation`.

`Authorization: Bearer <GoTrue access token>` says which agent login is
calling, and it resolves through `identity/agent-login.ts` rather than the
person path. A login is in `person_logins` or in `actor_logins`, never both, so
a person presenting themselves here is `AUTH_NO_AGENT_IDENTITY` 401 and an
agent presenting itself on the person path is `AUTH_NO_MEMBERSHIP` 403.

`X-Agent-Delegation: <credential>` carries the delegation `task.pickup`
returned. It is a header and not a body field for the same reason the bearer
token is. A credential in a body is a credential that gets logged with the
payload, stored in the register row and compared by a digest.

An agent credential (API-2) is the other bearer this prefix takes: the secret
a person issued on Settings ▸ Access, as `Authorization: Bearer`, with no agent
login behind it and no `X-Agent-Delegation`. It is told from a sign-in token by
its form and never reaches the provider's verifier, and this prefix never reads
a session cookie. Its security signals (S0-2) name it by the digest of its
digest (`credentialSubject`), the value its refused attempts are stored under,
never the stored hash or a slice of it. Its calls, reach and refusals are in
AUTHORITY.md, "Agent credentials (API-2)"; past a limit it answers
`AGENT_QUOTA_EXCEEDED` 429.

A credential write that still fails after its permitted retry records one
`failed` audit event in a fresh transaction, attributed to its agent actor,
while the credential remains live in that business. The original fault is
returned even if recording also fails. Reads and export-limit refusals do not
add failed-write events. Neither the bearer nor payload values enter this
failure record or its warning; sealed values use the existing keyed digest.

An agent login confers nothing on its own. With no `X-Agent-Delegation` header
it may read `task.queue` and call `task.pickup` (`BEFORE_PICKUP`,
`commands/agent-envelope.ts`, read off the surface rows whose `agent` is
`before-pickup`) and nothing else. `task.decide` answers
`DELEGATION_EXCLUDES_DECISION` 403, `task.triage`, the intake operation,
`DELEGATION_EXCLUDES_INTAKE` 403 (minimum contract 6.1: intake is reached only
inside a decision), and every other operation, `session.capabilities`
included, answers `DELEGATION_EXCLUDES_OPERATION` 403
(`authorise`; minimum contract 8.2 case 9). A credential that is presented and
answers to no live delegation is `DELEGATION_NOT_LIVE` 401. It is deliberately
one answer for unknown, expired, revoked and settled. Telling them apart tells a
caller holding a stolen credential which of those it is
(`resolveDelegation`, `authority/delegations.ts`). The one exception is a
delegation revoked because its person lost the authority it draws on, which
answers `DELEGATION_NARROWED` (R-B). A name outside `AGENT_SURFACE` is refused
`DELEGATION_EXCLUDES_OPERATION` before any of this, credential or not, and
`task.triage` `DELEGATION_EXCLUDES_INTAKE` (`runAgentCommand`). After a pickup
every call is intersected with the
delegation on the spot: the collection, the action, and a `scope` that must be
exactly the one task it was minted for.

| Answer                          | Status | When                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `AUTH_NO_AGENT_IDENTITY`        | 401    | the login is not an agent login in this business                                                                                                                                                                                                                                                                                                                                                                                                       |
| `AUTH_SESSION_EXPIRED`          | 401    | the bearer's signature verifies and its `exp` has passed, or its session is past the 12-hour limit or was ended (C58)                                                                                                                                                                                                                                                                                                                                  |
| `AUTH_SESSION_IDLE`             | 401    | the renewal of a renewable session that ended at its idle end (8 hours with no input); the door answers `AUTH_SESSION_EXPIRED`                                                                                                                                                                                                                                                                                                                         |
| `DELEGATION_NOT_LIVE`           | 401    | a presented credential that answers to no live delegation                                                                                                                                                                                                                                                                                                                                                                                              |
| `DELEGATION_OUT_OF_PURPOSE`     | 403    | a sibling task, a collection or an action the purpose does not carry, or a call over the whole business (`task.create`)                                                                                                                                                                                                                                                                                                                                |
| `DELEGATION_NARROWED`           | 403    | the purpose reaches the call and the person's live grants no longer cover it, or the delegation was revoked for `authority_lost`                                                                                                                                                                                                                                                                                                                       |
| `DELEGATION_EXCLUDES_DECISION`  | 403    | `task.decide`, always: at the envelope with no credential, and from L4's `decideAsAgent` asking L2 under a delegation                                                                                                                                                                                                                                                                                                                                  |
| `DELEGATION_EXCLUDES_OPERATION` | 403    | any name not in `AGENT_SURFACE` but `task.triage`, whose seventeen members are the queue, a pickup, a handback, a heartbeat, a dispatch, an observe, a check, `task.read`, `task.comment`, `task.propose`, `task.create`, `task.decide`, `session.capabilities`, `model.call`, `run.revise_state` and AW-11's `run.delegate_child` and `run.child_handback`; or, with no credential, any name but the queue, a pickup, `task.decide` and `task.triage` |
| `DELEGATION_EXCLUDES_INTAKE`    | 403    | `task.triage`, always, with a credential or without one                                                                                                                                                                                                                                                                                                                                                                                                |
| `DELEGATION_ALREADY_LIVE`       | 409    | a pickup under a purpose word the agent already holds a live delegation for                                                                                                                                                                                                                                                                                                                                                                            |

A handback or heartbeat names a lease, not a task, so the task it is checked
against is read from the lease (`namedTaskId`). A handback naming a lease on
another task is `DELEGATION_OUT_OF_PURPOSE`. `LEASE_NOT_OWNED` is the answer
for a stale fence on the agent's own task. A lease call names its task through
its lease only: a stray `recordId` beside the `leaseId` plays no part in the
one-task check, and a `leaseId` that is not a uuid is checked on the
delegation's own task, so it answers as a fabricated one does. The one-task
ceiling (`checkDelegatedAuthority`, `authority/delegations.ts`) compares uuids
whatever their letter case, because `namedTaskId` lower-cases a uuid
`recordId` before the check.

**The request's shape is checked before authority** (`parseOperands`, called
from `runAgentCommand` before `authorise`). A system-owned field
(`SYSTEM_OWNED_FIELDS` in `commands/prepare.ts`) is refused
`FIELD_NOT_WRITABLE` 422 naming the keys (D06). The audit row keeps the
attempt, by name alone for a client-data command, and the response never does. `leaseSeconds` on a pickup or heartbeat, when present,
must be a positive whole number, and `report` on a handback, when present, must
be an object. Any other present value, `null` included, is
`FIELD_VALUE_INVALID` 422. Leave either out to take the default. A `report` or a
`successor` holding a NUL or an unpaired surrogate is `FIELD_VALUE_INVALID` 422
naming `report` or `successor.<key>`, and nothing is retained
(`handbackOperands`). A non-null
`actualMinor` on a handback is `ACTUAL_EXPENDITURE_UNSUPPORTED` 422 here too,
before authority, which is what keeps it out of the restricted report intake.

An agent and a person refused for the same operand or the same missing task are
told the same words: the person entry's. For `leaseSeconds` that is "Name a
whole number of seconds from 1 to <route maximum>, or leave it out."
(`tasks-lease.ts`), and for `NOT_FOUND` the two identifier lines
(`refuseNotFound`). The agent entry still refuses a malformed operand before it
reads the delegation.

**A repeated agent `operationId` is released only under current rights** (the
register branch of `runAgentCommand`). A stored refusal replays as stored. A
stored success is checked again first. A read, comment or heartbeat replay
answers today's refusal (for example `DELEGATION_NARROWED` or
`DELEGATION_NOT_LIVE`), with no stored detail, once the grant, delegation or
expiry has changed. Those rows of `AGENT_OPERATIONS` replay as `reauthorise`,
and `releaseReplay` (`commands/agent-replay.ts`) runs `authorise` again. A
`session.capabilities` or `task.queue` replay is served again for the rights
held now (`serveAgain`), so a queue read before a pickup and repeated under a
delegation answers the narrowed queue (#169). A pickup replay is checked against the delegation it
minted (`replayPickup`). A handback settles its own delegation, so its receipt
is returned only to the credential that settled it (`replaySettledHandback`).
All three are in `commands/agent-replay.ts`. The register row is left as it
was. A request the register already holds is answered by `answerReplay` in the
same file, which releases a stored success through `releaseReplay`. An agent
call that does not apply ends in `settle` in `commands/envelope.ts`, which
writes the register row and the audit row, as a person's call does.

**A replayed pickup derives its credential again.** The register keeps the
pickup's answer with a null credential (`storable`). A replay of a lost pickup
response, sent with the same operation id and body and no credential, returns
the same handles and the same credential only while the delegation is live, the
delegating person's grants still cover the purpose, and the receipt's lease,
reservation, attempt and approved version are still bound, live and current.
Otherwise it answers the current refusal and no receipt content. A delegation
minted before migration 0022 (`legacy-random`) replays its handles with
`credential: null` and `credentialNote: "CREDENTIAL_NOT_REPLAYED"`
(`CREDENTIAL_NOT_REPLAYED`, `replayPickup`).
`tests/pickup/pickup-replay-lost-response.test.ts` holds the derived replay,
and `tests/pickup/pickup-replay-keys.test.ts` the legacy row and the key
cases. The key, and what happens when it is missing, are in
[RUNTIME.md, "The delegation credential key"](RUNTIME.md#the-delegation-credential-key).

**The agent entry retries once.** `executeAgentCommand` runs a call again, once,
in a fresh transaction when the shared `isRetryableViolation` predicate
(`commands/register-store.ts`) admits the failure: a lost identity claim, a lost
unique-value claim, a deadlock victim (`40P01`) or `AffectedSetChanged`. That
is the same predicate and the same bound as the person entry (`executeCommand`,
`commands/envelope.ts`). One
agent command reaches a thrower of `AffectedSetChanged`: `task.handback`, whose
lease-binding recheck under the locks (`core-runtime/src/handback.ts`) throws it
when the binding differs from what discovery read. The other throwers are
`grant.revoke`, `delegation.revoke`, `task.propose`, `task.cancel` and startup
replay, none of which an agent is served. `tests/runtime/retry-gaps.test.ts`
holds the handback case with a limit: no statement on this head changes the
binding's columns, so the test simulates a changed binding by rewriting that
read's result. It proves the thrown type and the one retry, two attempts with
nothing written, and not a race that can happen. A second loss reaches the
caller as a fault. The person entry then writes one `failed` audit event in a
transaction of its own, which is not a command attempt. It names the actor the
attempt was admitted as, also when that person signed out or lost their access
in between (#1616). The agent entry writes
none. The retry adds no agent cancellation authority and no startup command
retry.

Which of these a caller can meet on this head, where each is raised and which
tests hold it are in [AUTHORITY.md, "Refusal codes, as L3 registered
them"](AUTHORITY.md#refusal-codes-as-l3-registered-them). The runtime's own
codes are in [RUNTIME.md](RUNTIME.md#refusal-codes-as-l3-registered-them).

`AUTH_SESSION_EXPIRED` is answered on both paths. The rule above still
holds for everything else: a missing, forged, unsigned or subject-less token
answers `AUTH_UNKNOWN_LOGIN`, because each is a guess. An expired token is not
a guess. Its signature verifies against this deployment's own secret, so whoever
sent it held a credential this server issued a session for. They learn nothing
from being told it has run out that they could not already prove, and they gain
the re-login path.

An agent is never an internal reader. It is a delegate working one task, not a
member of the business, so `task.read` gives it `externalCommentProjection`'s
answer and an internal note is absent from it rather than hidden in it (I09).
Its `history`, like everyone's, has no comment, note or time entries, so none
shows an author or time there (`historyOf`, `reads/task-history.ts`). Nor
does its `history` name a person behind any actor: `personId` and `actorName`
are null on every entry, and only `actorId` (for current staff and agents) and
`actorKind` remain. A change to a rank mark (`impact`, `confidence`, `ease`)
is not named in its `changed`, as the marks are not sent to it.
An agent's `task.comment` is `internal` only: `client` is
`AUDIENCE_NOT_PERMITTED` 422 on the agent prefix, and the agent credential on
the person prefix is `AUTH_NO_MEMBERSHIP` 403
(`tests/acceptance/comment-rulings.test.ts`).

A comment on a trashed task is `NOT_FOUND` 404 on the person and agent
prefixes, in the same body as an identifier nothing carries, and nothing is
written (`writeTaskComment`, `commands/tasks-comment.ts`; comment-rulings). The
person prefix answers it before comparing `expectedRevision`
(`prepareCommand`, `commands/prepare.ts`), so a pre-trash revision gets the
same bytes as a missing task.

### `budget.record_outcome` (T3d1)

`POST /api/b/<key>/budget/record_outcome` with `recordId` (the task),
`attemptId` and `outcome`, one of `nothing_happened`, `happened` or
`happened_differently` (O7). It asks `decide` on `billing` for the task (O8:
any person holding it), and no agent route serves it
(`DELEGATION_EXCLUDES_OPERATION`). Only an attempt held `liability_unknown`
takes one; any other is `LIABILITY_NOT_UNKNOWN`. Nothing happened releases the
whole hold and resumes the work on a new hold; it happened spends the whole
hold; it happened differently spends it and reopens the work. A retry under the
same `operationId` replays the stored answer.

A planning reply (AW-04) held unknown has no task and no attempt: its form is
the conversation's id as `recordId` and the call's id as `attemptId`. Only the
conversation's owner reaches it; anyone else is answered `NOT_FOUND` with
nothing written. The owner must also hold `decide` on `billing` across the
business, checked again at the locked instant, else `SCOPE_NOT_GRANTED`.

The task page's Agent pane offers the three outcomes, and the write-off below,
on the newest attempt of the run it shows when that attempt is held
`liability_unknown` (C54): it sends the attempt id the read showed and reads
the task again after every answer. It offers no fourth outcome; an effect not
yet known keeps its stop. The top-up on the same page is `budget.top_up`'s own
control (T2e).

### `budget.write_off` (T3c)

`POST /api/b/<key>/budget/write_off` with `recordId` (the task), `attemptId`,
`amountMinor` (whole minor units from 0 to the hold: the reserved maximum, a
lesser figure the evidence shows, or nothing) and `reason` (a written reason,
up to 2,000 characters). It asks `decide` on `billing` for the task, and no
agent route serves it (`DELEGATION_EXCLUDES_OPERATION`). Only an attempt held
`liability_unknown` takes one; any other is `LIABILITY_NOT_UNKNOWN`. A positive
amount settles the hold at that figure, with the attempt's outcome left
`unknown`; nothing abandons it under the cause `written_off`. The envelope
gives the whole hold back either way; no attempt, hold or envelope row is
added and no work moves. When the hold is above the business's four-eyes
band, the first holder's call answers `awaiting_second_approver` and moves
nothing; a different live holder naming the same attempt and amount applies
it, and the first holder again is `FOUR_EYES_REQUIRED`. A retry under the same
`operationId` replays the stored answer.

### `budget.set_planning_cap` (AW-04, U10)

`POST /api/b/<key>/budget/set_planning_cap` with `limitMinor` (whole minor
units above zero), `currency` (the price book's, `AUD`) and `fromLimitMinor`
(the limit the caller last saw: AUD 50, `5000`, while nobody has moved the
default; `null` never matches). It asks `decide` on
`billing` for the whole business, so owners and administrators; a grant on one
task does not reach it, and no agent route serves it
(`DELEGATION_EXCLUDES_OPERATION`). It writes the business's `budget_caps` row
keyed `planning` and no other; the body names no key. A `fromLimitMinor` that
is not the current limit is `VERSION_STALE` 409 naming the limit it is at
(`limitMinor=<n>`, the default's `5000` while there is no row), as a settings write names its
revision, and two setters at once from one limit leave one applied. The answer is the cap's id
and `{ key: 'planning', limitMinor, currency }`. A lower limit is taken even
below what is committed: the next planning reply that no longer fits is
refused ([RUNTIME.md](RUNTIME.md#the-planning-budget)). Until a person moves
it the cap is AUD 50, and `settings.read`'s `planningCap` shows it. It holds
`billing:decide`, so C59's step-up asks it in the envelope: `STEP_UP_REQUIRED`
403 past 60 minutes while the business's money step-up setting is on.

### Team invitations (C39-T)

`POST /api/b/<key>/invitation/create` with `name`, `email` and `role`
(`member` or `admin`); `invitation/resend` and `invitation/revoke` with
`invitationId`. Each asks `share` on `access` for the whole business
(`access:share`: owners and administrators), and no agent route serves them
(`DELEGATION_EXCLUDES_OPERATION`). A create or resend of an `admin`
invitation also asks `access:manage` for the whole business, and without it
is `SCOPE_NOT_GRANTED` 403 naming `role`, writing nothing; a revoke asks
`access:share` alone. A create writes a new person and the
invitation, pending for seven days; a resend moves that on by seven days; a
revoke ends it. An ended invitation is `TRANSITION_NOT_PERMITTED` 409 naming
`state`, another business's or an unissued id `NOT_FOUND`, an address already
pending or confirmed on a person with a membership or a login in this business
(a client's login included) `UNIQUE_VALUE_TAKEN` naming `email`, not counted. One
email, one login (#1999 D3): a create or a resend takes the address's lock
first in its own work and, last, refuses an address another business holds,
as a live pending invitation or as the confirmed address of a person with an
active login (teammate or client), with `LOGIN_HELD_ELSEWHERE` 409 naming
`email`, writing and extending nothing. The answer is the same whatever held
it and names no business; a malformed address is still `FIELD_VALUE_INVALID`,
judged before any other business is asked. An `admin` invitation's create and
resend ask `access:manage` again after the act's last wait. Creates
and resends are limited to 3 an hour per address and 30 an hour per person
(`RATE_LIMITED` naming `email` or `account`). An address counts its applied
acts; a person counts their applied acts and their acts refused
`LOGIN_HELD_ELSEWHERE`, so the question of whether an address has an account
at another business can't be asked without end. The answer is the invitation's id, its revision and
`{ invitationId, state }`. The business's worker expires lapsed invitations
(`expireInvitations`, audited `invitation.expire`).

The read `invitation.list` (`POST /api/b/<key>/invitation/list`, body `{}`)
asks the same `access:share` for the whole business and no agent route serves
it. It answers `{ ok: true, invitations }`, newest first, each
`{ invitationId, name, address, role, state, createdAt, sentAt, expiresAt }`:
`state` is `expired` once a pending invitation's lifetime has passed, before
the worker ends it, and `sentAt` is the last attempt the provider accepted or
delivered (`null` when none was). An invitation that ended longer ago than the
business's `retention_window_days` is left out of the answer, and nothing is
deleted; a pending one, and one whose password link can still be renewed, is
always listed. Only this business's invitations are listed,
and no enrolment token or hash is part of the answer. Without the key it is
`SCOPE_NOT_GRANTED` 403; a client-scoped grant does not count. Settings ▸
Access draws the form and the list for a holder of `access:share`
(`apps/web/src/screens/access/`).

Each create and each resend allows one email: `sendInvitation`
(`core-custody`) sends through the broker's `email.send` only while the
invitation is pending and has an applied act no send has answered, mints a
fresh enrolment token (32 random bytes of its own), keeps its SHA-256 alone
and records the attempt against it. It shares the inbox email's ceiling: one
limit, `email.send`'s catalogued concurrency, counts inbox and invitation
emails in flight together, each ask until custody's timeout and a minute's
grace have passed (`EMAIL_AT_CEILING` at it, writing nothing). The login
provider is never asked for a token. An address holding a person's login in
another business is refused at the create (above); an address an agent signs
in with is not yet judged there (#2758), and is refused at provisioning.

`POST /api/hooks/auth-email` is the login provider's Send Email hook, mounted
by `composeApi` when it is given the hook's secret (`AUTH_EMAIL_HOOK_SECRET`,
`v1,whsec_...`) and a mail broker. It verifies the Standard Webhooks
signature over the raw body before parsing (401), refuses a stale timestamp
(401) and a replayed message id (409, held in the attempt's `hook:<id>`
evidence), and answers every verified message 200 `{}`, sent or not. An
invitation message is sent through `sendInvitation` when exactly one business
holds a pending invitation for the address with an unanswered act; other
Auth mail (a reset among it) has no attempt yet and is not sent (C40). The
link a send mails is `/enrol/#<token>`: the token is in the fragment, which no
request carries to a server.

`POST /api/enrol` accepts an invitation on that link (C39-T): the page sends
`{ token }` alone, with no sign-in and no password, and no cookie is read or
set. The token's SHA-256 is found by `enrolment_token_find`, a security
definer answering only for a hash exactly one business holds. In that
business the accept takes the access lock shared, then the invitation's
address's lock, then the invitation's row, then the token's, and judges on the
clock, after the last wait:

- the token is unspent, in its own and its invitation's lifetime, and the
  invitation's newest;
- the invitation is pending;
- its inviter still holds `access:share` (and `access:manage` for an
  administrator's);
- the first-client gate is open for the invitation class, failing closed;
- no other business holds the address (#1999 D3, as at the create).

It then:

- spends the token;
- accepts the invitation;
- writes the person's acting identity, their address confirmed, a `supabase`
  login under a new id, its mapping and a membership in the invited role;
- owes that login to the provider in `login_provisions`;
- audits `invitation.accept` and `login.create` as the business's worker;
- judges the two lifetimes and the inviter again after those writes' own
  waits, and rolls them all back if one lapsed (`ENROLMENT_LINK_INVALID`).

It gives no grant: an administrator grants on the Access screen. The answers
are:

- 200 `{ accepted: true }`;
- 401 `ENROLMENT_LINK_INVALID` for every link that is not live;
- 409 `ENROLMENT_NOT_YET` while the gate is shut;
- 409 `LOGIN_HELD_ELSEWHERE` while another business holds the address, the
  link unspent: it accepts once that hold ends;
- 400 `ENROLMENT_MALFORMED`;
- 413 `ENROLMENT_TOO_LARGE`;
- 503 `ENROLMENT_FAULT`.

The provider's login is made later by the M5 unit, which alone holds the
provider's key, under that id. The unit then mails a link to set the password.
When the provider already holds a user for the address under another id, the
provision is `held`: the login's mapping is switched off, as it can never sign
in, which frees the address, and one `login.create` audit event is refused
`LOGIN_HELD_ELSEWHERE`, naming the login alone.

## Tags

`task.read` carries `tags` (MP-4-11): the tags the task carries, `{ id, name }`
by name. `tag.list` is the business's vocabulary, asked as `task:read` of the
business, so a reader held to one client's records is refused rather than
shown the names every client's tasks carry.

`task.todos` is the reader's own to-dos (MP-7-1): the open tasks assigned to
the reader's person, on any board, soonest due first. Open is the rank's rule
(not completed, cancelled or archived). It is asked as `task:read` of the
business, the reader is a filter of the query, and each row carries its `tags`
and `waitingComments`, the client messages owed a reply by the team, derived
as `task.read` derives each message's signal. It also carries its `category`
and `whoseMove` (DP-14, as the task page derives it): `Review` while a gate on
the task is pending and not expired, `Agent` while a reservation on one of its
runs holds a live lease, `Team` otherwise. The to-do chips filter on both. No
agent reaches it.

Scoped (MP-7-2), it takes `person` (a teammate's open tasks),
`client` (every open task under that client, whoever holds it), or both
as an intersection. An explicit person also needs business-wide `person:read`;
a client must be in the caller's current `client.list` vocabulary. The owning
task key is unchanged: `task:read` of the business already reaches every task
there, so a scope narrows the list and never widens it, and a reader held to
some records is refused before any person is looked up, told no count. A
person who is not an active member here (another business's included) is
`NOT_FOUND`, and so is a client outside the caller's permitted `client.list` vocabulary
(another business's and a made-up id are one answer); a client here with
nothing open is an empty list.

`tag.create` takes `tag:write`, asked of the business: one name per business
whatever its case (a unique index on the lower-cased name, so two creates of
one name at once leave one). `task.add_tag` and `task.remove_tag` take
`task:write` on the task named in `recordId`, and a tag from the business's
vocabulary. Neither names a revision: a task's tag is a row beside the task.
Removing a tag from a task leaves it in the vocabulary. Each is audited under
its own name (`tag created`, `task.tag added`, `task.tag removed`). No agent
reaches them yet, although the key catalogue allows both keys inside a
delegation.

`docs.create_folder` (`name`, `parentId?`), `docs.create_page` (`folderId`,
`title`, `body`) and `docs.update_page` (`pageId`, `expectedVersion`, `title?`,
`body?`) take `docs:write`, asked of the business and again by the Docs store
once its rows are held (#2493). Docs are the business's own: a grant held at one
client covers none of it. A folder or page that is not here is `NOT_FOUND`
naming its field; a folder name taken under the same parent is
`UNIQUE_VALUE_TAKEN` naming `name`; an update whose `expectedVersion` the page
has moved past is `VERSION_STALE` naming `expectedVersion` and writes nothing.
Each create and update appends one row to `docs_page_versions`; the answer's
`detail` carries `folderId`, or `pageId` and `version`. No agent reaches them
yet, although the key catalogue allows `docs:write` inside a delegation.

`docs.create_folder` with `clientId` instead of `name` and `parentId` opens that
client's own folder (#2930): the first one makes it at the top of the tree, named by
the client, and every one after answers the same folder; its `detail` carries
`folderId` and `created` (`true` the first time). Each client has one folder, even
when two first opens race. A client not of this business is `NOT_FOUND` naming
`clientId`; a `name` or `parentId` beside it is `COMMAND_BODY_INVALID` naming that
field, and so is an agent's `clientId`: a person opens a client's folder. A
client's folder is neither renamed nor moved (`FIELD_VALUE_INVALID` naming
`folderId`); the folders and pages inside it are, as any others. An agent reaches
no client's folder yet: its `docs.tree` leaves out every client's folder and
everything under one, a page there is `NOT_FOUND` to it, and its write naming such a
folder or page, or moving a page out of one, is `NOT_FOUND` naming that field. An
agent's standing credential (API-2) reaches no Docs read
(`DELEGATION_EXCLUDES_OPERATION` 403). Its Docs writes run as its person within
its ticked keys, as before: it opens no client's folder (`COMMAND_BODY_INVALID`
naming `clientId`), and its write naming a client's folder or a page in one, or
moving a page out of one, is `NOT_FOUND` naming that field.

A voice pack's page (`voice_pack.publish`, #2934) carries its client by a key of
its own: `docs.tree` gives it a `clientId`. An agent or a standing credential is
refused it as above wherever a person moves it, also outside the client's folder.

`docs.rename_folder` (`folderId`, `name`) and `docs.move_folder` (`folderId`,
`parentId?`; none moves it to the top) take `docs:write` the same way (#2514),
and `docs.update_page` takes a `folderId?` that moves the page, as a save that
names its `expectedVersion` and appends a version row. A move under the folder
itself or one of its own subfolders is `FIELD_VALUE_INVALID` naming `parentId`;
a name the target folder holds already is `UNIQUE_VALUE_TAKEN` naming `name`.
Their `detail` carries `folderId`.

`docs.tree` (no operands) and `docs.page` (`pageId`) take `docs:read`, asked of
the business. The tree answers `folders` (`id`, `name`, `parentId`, `null` at
the top, and `clientId` on a client's own folder, whose `name` is the client's)
and `pages` (`id`, `folderId`, `title`, `version`), never a body. The
page answers `document` (`id`, `folderId`, `title`, `body` as Markdown text,
`version`, `updatedAt`); a save names that `version`. Another business's page
is `NOT_FOUND` naming `pageId`, as a missing one is, and a grant held at one
client reads neither. No agent reaches them yet.

## Reads

`task.read`, `task.board`, `task.queue`, `gate.pending`, `task.bin`, `task.ledger`, `task.search`,
`person.list`, `team.list`, `tag.list`, `task.todos`, `preset.plan`, `settings.read`,
`session.capabilities`, `access.read`, `inbox.read`, `inbox.count`, `inbox.unattended`,
`conversation.read`, `conversation.list`, `conversation.allowance`, `conversation.models`, `definition.attribution`,
`trace.read`, `invitation.list`, `chat.conversations` and `chat.messages` are declared in `COMMAND_SURFACE` with
`kind: 'read'`. The boundary branches on that and calls the executor the
composition root supplies:

```ts
executeRead(database, businessId, presented, request) => Promise<unknown>
```

exported as `executeRead` from `packages/core-commands/src/reads/execute.ts`,
returning either the contract's `{ ok: true, ... }` shape or a command refusal.
`executeRead` is a required option of `createApi`, so every declared read has
an executor.

`inbox.read` answers the caller's own items as `{ ok: true, inbox }`: every
open item, and the newest 50 closed ones (`INBOX_HISTORY_PAGE`) about a task
the caller reads now, oldest raised first. `inbox.count` answers
`{ ok: true, owed }`, the list's counted entries, counted in one query under
the same rule (`reads/inbox.ts`). Access is derived for every item inside the
read's own query, so neither read grows with a person's closed history. The
page of closed items is found from the caller's grants: each task they read
(the whole business on the history index; otherwise each task a grant names
or reaches through its client, on the per-task history index; both migration 0044) gives its newest 50, and the newest 50 of those are the page.
An item about a task the caller cannot read is never looked at for the page,
so it takes no place in it and another client's change never moves it. Those
items are read beside the page, newest first, from the page's oldest item on
and at most 200 closed items (`INBOX_HISTORY_SCAN`); the records read returns
them as withheld and the list does not show them. A readable entry about a planned run carries `alert`,
T2h's latest alert on that run (the same record, `id`, `kind`,
`waitingReason` and `raisedAt`, that the task page and the queue read show);
no other read carries it. A readable entry carries its pointers, its task's `key` and `title`,
and `closedBy`, the decider's `personId` and `name` once it is cleared, all
read in the same transaction, so the item stores none of them. The `key` and
`title` are read in a statement that asks the caller's task `read` again, so a
task whose read ends mid-read is named nothing. It carries
`client`, its task's `clientId` and `name`, only where the caller reaches that
client as `client.list` does (MP-7-3's groups): a caller who holds the task
alone is not told its client. A gone entry
carries its own identity and axes and nothing of the task. An item about a
team conversation (C71, a mention in it) is held by the conversation's current
members alone, whatever task grants they hold, in the list, the count, `inbox.seen`
and `inbox.unattended` (listed only to a viewer in the conversation); a readable
one carries `conversation`, `{ conversationId, kind, name }` (`name` a group's,
null on a direct one), in place of `task`, asked again in the statement
that reads the name, so one whose access ends mid-read is named nothing. The dock's
Notifications panel and `/inbox/` draw both reads (`apps/web/src/screens/Inbox.tsx`,
MP-7-3); the Projects board draws neither.

A mention, and a reply in a thread the reader wrote in (#4056), is news: its
reader seeing the message closes it (#4055). It is
`cleared`, closed by them and stamped seen, by `chat.mark_read`, `task.mark_read`,
`inbox.mark_read` or `inbox.seen`, never by a send or by opening the list, and
stays findable among the closed items. Deleting the message withdraws it. An
assignment is news too (#4070): `task.mark_read`, which with no `upTo` says only
that the task was opened, and `inbox.mark_read` clear it, unless the task is an
onboarding step ready for its move, which stays until the move is made. Every other
reason is owed and stays open and counted when it is seen. A reply's item
is shown to staff alone, is never emailed, and is no category of
`notifications.set_channel`.

The board's stream (INB-1f) is `GET <person prefix><business>/live` naming no
`topic`, or the same stream as the topic `board` on C4's one stream per tab
(`?topic=board` beside `task:<id>` topics, `apps/api/live-follow.ts`), where
every frame it sends is labelled `board` and names no task, and it ends alone
as a task topic does; the rest of this paragraph is its frames on its own route.
It sits beside T2f's
`/live/task/:recordId` and through the same door (`apps/api/app.ts`, `apps/api/live-board.ts`). The
join is `joinLiveBoard` (`reads/live-join.ts`): a person inside the business,
never an external reader or an agent, holding a live grant. It sends `resync`
on connect and after the listener reconnects, `invalidate` whose data is a
task's identifier only when the caller may read that task now (asked per event
as T2f asks `task.execution`), `inbox` with no data when what `inbox.read`
shows the caller changed (the topic names no item, so the stream compares a
digest of that read, `shownInbox`, and a change to an item the caller is not
shown says nothing), and `closed` the first time the join is refused again (at
every recheck, 30 seconds by default, and before each batch). The stream hears
the inbox of the person the bearer resolves to, asked at each batch and again
after each task read and each changed inbox digest, before its frame: if that is now another person,
the previous person's topic is dropped unsaid, the new one's is heard, and the
stream says nothing until its next recheck sends `resync`. The inbox topic is
`business:inbox:person`, sent at commit by migration 0043's trigger on
`inbox_items`, and the fan-out (`apps/api/live.ts`) hands it only to that
person's streams in that business. The web follows the `board` topic through the tab's one
hub: the board screen re-reads the board on `invalidate` and the inbox list and
count on `inbox`, the Inbox screen re-reads on either, and while the stream is
down the hub's 30-second floor re-reads them (`apps/web/src/data/board-live.ts`).

A team conversation is a topic on the same stream (C71, CS-7.42): `?topic=conversation:<id>`
beside `task:<id>` topics, its frames `resync`, `invalidate` and `closed`
labelled with the topic as a task's are, and no presence. It is admitted at the
join and asked again before each delivery and at each recheck by
`admitConversations` (`reads/live-chat.ts`): staff holding `chat:comment` who
are a current member of it. Anyone else is `NOT_FOUND` 404, the same bytes for
another person's conversation, another business's, one the caller has left and
an id never issued; an open stream of a member who leaves or is removed is
`closed`. The topic is `business:conversation:<id>`, stamped in the live
change record (`subject_kind` `conversation`, migration 20261006235000) and notified at
commit by a message, a change to the conversation's record and a member joining
or leaving, never by a read marker. The board stream hears it too and asks
`hearsConversation` whether its person is a current member, before the join
and again after it, so one removed meanwhile is told nothing; to a member alone
it says `conversation`, labelled `board` and naming no conversation, so the Team
tab's mark re-reads `chat.conversations`. After the listener reconnects,
when a conversation's signal may have been lost, it asks the same of any
conversation and says `conversation` once to a current member of one. _Changes
since_ lists tasks alone.

`task.read` carries the task's comments. An internal reader, meaning a
membership role of `owner`, `admin` or `member`, is given every comment in full.
Every other role is given `externalCommentProjection`'s answer, which is the
client comments in the fields the catalogue marks `shared` (`id`, `audience`,
`author`, `body`, `comment_type`, `posted_at`). External is the default, so a
role nobody classified sees the client view rather than everything.

A reader who is not internal on the person prefix gets a different key:
`{ ok: true, sharedTask: { id, revision, fields, comments } }`, never `task`
(the `serve` of the `task.read` row in `READ_CATALOGUE`, `reads/catalogue.ts`;
`SharedTaskView`, `reads/requests.ts`). `revision` is the record's version,
which an external party with a provisioned `comment` grant sends as
`expectedRevision` on `task.comment` (AUTHORITY.md, R4).
`fields` holds the task fields the catalogue marks `shared`. A shared task
shows its client `title` and `state` (Nathan's I09 ruling, OWNER-CARD section
6), both classified `shared` on the task spine (`tasks/spine.ts`). `state` is
shown as the state's label, never its identifier (`readSharedTask`,
`reads/tasks.ts`). Every other field stays `internal` unless the catalogue
classifies it. The classification lives in `field_defs`, which the seed writes
through `installTaskSpine` (`tasks/install.ts`), not a migration. A reseed
brings an earlier install forward: on an existing task type the installer sets
`title` and `state` to `shared` where they differ (`reconcileVisibility`,
`tasks/install.ts`), so an upgraded business shows both as a fresh
one does.

For an external party, a `task.read` of a record its shares do not cover and
any `task.board` answer `NOT_FOUND` 404 (the row's
`outsiderNotFound` in `READ_CATALOGUE`, `reads/catalogue.ts`, checked in
`serveRead` when the grant check refuses, `reads/dispatch.ts`;
minimum contract 8.2 case 7). Once `grant.revoke` removes an external party's
last live share, their next read is refused earlier, at login resolution:
`AUTH_NO_MEMBERSHIP` 403, since they now hold neither a membership nor a share
(`resolveLogin`, `identity/login-resolution.ts`). Neither answer carries task
content. The agent path is unchanged: an agent reads its own task through
`externalCommentProjection` under `task`.
`tests/acceptance/external-party.test.ts` drives all of it over HTTP, and matrix
case (g) carries the rows. The server declares the two answers as
`TaskReadResult = InternalTaskRead | SharedTaskRead`
(`packages/core-wire/src/views.ts`), and the web imports that type
rather than keeping a copy; the two are told apart by the key.
`InternalTaskRead` also carries `states`: the business's live task states
in the workflow's order (`position`), each `{ id, key, label,
machineCategory }`, the status select's choices and the ids `task.set_state`
takes (`reads/task-states.ts`). It is served only with a found task; a
refusal, the shared answer and an agent's read carry none.

| Read                   | Route                   | Body                     | Answer                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Refusals it can answer                                                                                     |
| ---------------------- | ----------------------- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------- |
| `settings.read`        | `/settings/read`        | `{}`; it takes no fields | `{ ok: true, settings: [{ key, value, valueType, revision, updatedAt, updatedByActorId }] }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | `SCOPE_NOT_GRANTED` 403, `FIELD_NOT_WRITABLE` 422, `AUTH_NO_MEMBERSHIP` 403                                |
| `session.capabilities` | `/session/capabilities` | `{}`; it takes no fields | `{ ok: true, personId, businessKey, grants: [{ collection, action }] }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | `SCOPE_NOT_GRANTED` 403, `FIELD_NOT_WRITABLE` 422, `AUTH_NO_MEMBERSHIP` 403, `AUTH_SESSION_EXPIRED` 401    |
| `access.read`          | `/access/read`          | `{}`; it takes no fields | `{ ok: true, team, clients, agents, clientRecords, clientPrivacy }` (`clientRecords`: every client `{ clientId, name }`; `clientPrivacy`: each client's settings, C60): each person `{ personId, name, permissions: [{ collection, action, scope, stepUp }], grants: [{ grantId, collection, action, scope }] }` (`stepUp`: per key, the money step-up is asked before that key, by `asksMoneyStepUp`, C59; switching the money step-up off is asked on its own and is not marked; `grants`: their live grant rows in this business, each revocable by `access.revoke`), each agent its `person`, `purpose`, `expiresAt` and `permissions` | `SCOPE_NOT_GRANTED` 403 without `access:manage`, `FIELD_NOT_WRITABLE` 422, `AUTH_NO_MEMBERSHIP` 403        |
| `session.person`       | `/session/person`       | `{}`; it takes no fields | `{ ok: true, person: { name } }`, the caller's own name                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | `FIELD_NOT_WRITABLE` 422, `COMMAND_BODY_INVALID` 400, `AUTH_NO_MEMBERSHIP` 403, `AUTH_SESSION_EXPIRED` 401 |
| `session.portal`       | `/session/portal`       | `{}`; it takes no fields | `{ ok: true, portal }`: `null` for a teammate; `{ client: { id, name } }` for a client's login reaching one client; `{ client: null }` for one reaching none or several                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | `FIELD_NOT_WRITABLE` 422, `COMMAND_BODY_INVALID` 400, `AUTH_NO_MEMBERSHIP` 403, `AUTH_SESSION_EXPIRED` 401 |

`session.portal` is the sign-in's face read (#2724): asked after
`session.person`, it says whether the session is drawn in the team's frame
(`null`) or a client's, and which one client it opens. Like `session.person` it
asks no grant, takes no identifier and is never an agent's; a person with no
membership and a business-wide grant is refused at the door as before. It and
`questionnaire.get` are served from one snapshot, as `task.read` is
(`reads/execute.ts`): standing, grant and rows at one instant, so a revoke
committed during the read leaves an answer true at that instant and the next
request is refused.

`session.person` and the command `session.end` are the person menu's (C23).
Neither asks the grant model: `session.person` answers anyone signed in with
their own name, a member holding no grant and a client outside the business
included, and `session.end` is `account:write` on the caller's own account,
which every signed-in person holds and nobody holds on another's
(`authorisedOn: 'self'`, `packages/core-wire/src/surface.ts`). Neither takes an
identifier, so a body naming a person, an actor or an account is refused rather
than read. `session.end` takes only `operationId`, answers
`{ recordId: null, detail: { ended: 'sign-out' } }`, and ends the caller's own
session at the door in the same transaction as its audit event, `session.end`
on the business's chain naming the actor (#2427): from that commit the same
bearer is refused `AUTH_SESSION_EXPIRED` in every business the login reaches,
and the person's other sessions stay signed in. A session an ending reached
first is refused the same way. The identity provider's session is ended by the
sign-out route, `logout?scope=local`, which the browser calls after it and which
still signs out there when `session.end` has already ended the session. Neither
is an agent's.

`settings.read` takes `read` on `settings` while the two settings commands take
`manage` on the same collection. The asymmetry is deliberate. A setting is a
business fact every member works against, and changing one is an authority
change. The four-eyes band is stored and shown. `settings.set_four_eyes_threshold` writes it
(`commands/settings-write.ts`) and `settings.read` returns it. Its consumers
are the top-up (`budget.top_up`, T2e), the write-off (`budget.write_off`,
T3c) and AW-05's top-up at the budget stop, `run.top_up`
([The answers at the budget stop](#the-answers-at-the-budget-stop)), which produce `FOUR_EYES_REQUIRED`. `task.decide` produces
`FOUR_EYES_REQUIRED` without the band since T2g: the person a task is assigned
to may not decide its gate. The seed gives
`settings:read` to `admin` and to `member`; the write stays with `admin`.

**`settings.read` carries a `revision` on every setting.** It is the number
migration 0020 gave `business_settings`, and it is the number the two settings
commands take back as `expectedRevision`, so a screen that read a value can
write it back against the version it saw. Alongside it the row still carries
`updatedAt` and `updatedByActorId`, which say when the value last changed and
which actor changed it. One statement reads the value and its author
(`BusinessSetting` carries `updatedByActorId`), so both come from one commit.
Both are null on a value nobody has written since it shipped. A `revision` in a
read a caller then writes against is the whole of the optimistic check. There
is no other watermark.

`session.capabilities` is the one read with no collection of its own to hold
a grant on. It reports what the caller already holds, so it asks no single
grant; instead it is answered only to a caller who holds at least one. A member
holding no live grant is refused `SCOPE_NOT_GRANTED` 403, like every other
operation, and never answered with an empty list (the `session.capabilities`
row of `READ_CATALOGUE` and `NO_GRANT_AT_ALL`, `reads/catalogue.ts`; minimum
contract 8.2 case 3). A login that resolves to neither a membership nor an
external party's live share is `AUTH_NO_MEMBERSHIP` before any read runs. An
external party is shown its shares' pairs. The grants are read live in the
caller's own transaction through the same `effectiveGrants` the authority check
uses, so a grant revoked a moment ago is already missing from the answer. It
never carries a secret, and it never carries another person's grants. The
subjects are the session's own and there is no parameter to point at somebody
else.

On the agent prefix the same name answers only under a live delegation.
Before a pickup it is refused `DELEGATION_EXCLUDES_OPERATION` 403, and a
presented credential that is not live is `DELEGATION_NOT_LIVE` 401 (`authorise`,
`commands/agent-authority.ts`). Under a live delegation it answers only while the
delegation and the delegating person's current grants intersect on the purpose
record (`read`); otherwise it is `DELEGATION_NARROWED`. It answers the agent's
own capabilities and not the delegating person's: `agentActorId`, `businessKey`,
the delegation's `purposeScope`, `{ kind: 'record', id }`, and `grants`, which
is the current intersection of the delegation's purpose and the delegating
person's effective grants on the purpose record (root ruling 5,
`capabilitiesOf`). With every grant held that is `task` `read`, `comment` and
`write`. A pair the person lost is absent. The exception is a `grant.revoke`
that leaves the person without `write` on the task: it revokes the delegation
itself for `authority_lost`, and the answer is then `DELEGATION_NARROWED`.

**One shape on both prefixes.** Both answers are flattened beside `ok`, and
neither carries a `detail`. The subject fields differ because the subjects do,
and `businessKey` and `grants` sit at the same level on both:

| Prefix                     | Body on success                                                 | Code                                                                                                         |
| -------------------------- | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| person, `/api/b/:key/...`  | `{ ok: true, personId, businessKey, grants }`                   | the `session.capabilities` row of `READ_CATALOGUE`, `reads/catalogue.ts`                                     |
| agent, `/api/a/b/:key/...` | `{ ok: true, agentActorId, businessKey, purposeScope, grants }` | `capabilitiesOf` (`commands/agent-operations.ts`), flattened by `agentAnswer` (`commands/agent-envelope.ts`) |

The agent handler still stores the answer as the handle every agent command is
stored as, `{ recordId: null, revision: null, detail }`, so a replay reads the
same register row. `agentAnswer` flattens it at the wire, called from the agent
route in `apps/api/app.ts`, for the first answer and a replay alike. Every other
agent answer keeps its payload under `detail`.

The agent answer's `grants` is read on every call and on every replay: a
replay is authorised as a fresh call and projected again for the credential
presented now, so a replay under another delegation answers that delegation's
scope and never the first one's (`serveAgain`).
`tests/commands/agent-capabilities-intersection.test.ts` holds both over HTTP.
`tests/api/capabilities-shape.test.ts` asserts the one shape on both prefixes
and on a replay ("answers flattened beside ok on both, and on a replay").
`tests/acceptance/role-case-matrix.test.ts` asserts the person answer flattened
with no `detail` and the no-grant refusal in case (e) ("(e) refuses every
caller who holds nothing, and never answers empty"). It asserts the pre-pickup
refusal in case (h) and the agent answer flattened with the picked-up task as
`purposeScope` after a pickup in case (i), both in "(h), (i), (j) and (g): the
agent journey, generated over the whole table".

**A read payload naming a fact the server owns is refused** `FIELD_NOT_WRITABLE`
422, naming the offending keys. It is the commands' own rule, applied by
`serveRead` (`reads/dispatch.ts`) through `prepare.ts`'s `claimedSystemFields`
rather than a second copy, so `actor_id`, `business_id`, `revision`,
`updated_at`, the installed system fields and the rest are refused on a read
exactly as they are on a write (D06). This used to be a silent drop with a `200`
on top, which is the weaker answer the accepted ledger rules out. A client that
believed it had set `actor_id` got a success and no correction, so the mistake
lived in the client and the server looked fine. The audit row's `attempted` column keeps only the sorted field names,
never their values. No attempted value reaches the response either.

**A read takes only its own identifier.** `task.read` takes `recordId`,
`chat.messages` takes `conversationId`, `task.mentionable` takes `recordId`; `task.board` takes `board`, or `mode: "aggregate"`, with optional `person` and `client`; `task.todos` takes `person`, `client`, or both as an intersection;
`task.queue`, `task.ledger`, `task.search`, `person.list`, `team.list`,
`tag.list`, `preset.plan`, `settings.read`, `session.capabilities` and
`access.read` take none. Any other identifier field, a `recordId` on any of
those twelve included, is `COMMAND_BODY_INVALID` 400 naming
it, audited, and the same answer for an own, a foreign and a fabricated id
(the row's `identifiers` in `READ_CATALOGUE`, `reads/catalogue.ts`, checked in
`serveRead` after the system fields, `reads/dispatch.ts`).
`tests/api/boundary-read-targets.test.ts` holds it. The agent prefix answers the
same for `task.queue`, `task.read` and `session.capabilities`, from the same
list (`READ_CATALOGUE`), before the delegation is read (`parseOperands`,
`commands/agent-operations.ts`). `tests/api/agent-read-targets.test.ts` holds
it.

**Every read writes an audit event**, of the same shape the commands write,
successful and refused alike (I13). Its `operation_id` is null: a read has
nothing to replay. A read of one task carries that task as the subject, which
is what makes "who looked at this" answerable. The task's own `history`
excludes the reads, because a history is what happened _to_ the task. It is
the commands listed in `HISTORY_OPERATIONS` (`core-wire/src/history-words.ts`)
and nothing else: no comments or their edits, no time or its notes, no
preferences and no agent run checks (U116). Each entry carries `eventId`, its
audit event's id. Where the event recorded the fields it changed
(`audit_events.field_changes`, P20), `changed` lists their keys, only those in
`HISTORY_FIELDS` and the reader may see; an event recorded before that, or
naming none of them, has no `changed` and reads by its command ("Details
changed"). A `task.update` that changed no field is left out; any other
command stays, as a cancel or a restart writes no task field.
Each history entry names who made the change (MP-4-16): `actorKind`
(`person`, `agent` or `worker`) and, for a person's actor, `personId` and
`actorName`, the person's display name, joined inside the business; the page
draws a person by name and the other two as "AI agent" and "The system", never
an actor identifier. Only an internal reader gets the person, and only for
current staff (an active membership here in an internal role): a former
member or a client's person is null for both, and the page says "Someone".
**Wire change (U116):** `actorId` is now `string | null`: set for current
staff and for an agent of this business, so an agent's change always reads as
an agent's, and null for anyone else.

`task.read` takes `historyEventId`, a UUID, and answers `historyEvent`: that
entry of the task's own `history`, found in the same entries the reader is
sent, or null when they hold none (another task's event, a comment's, another
business's). It is refused `FIELD_VALUE_INVALID` when it is not a UUID or the
read asks for `brief` or `standard`, which carry no history, and `NOT_FOUND`
for a reader of the shared view, which has none.
`settings.read`, `session.capabilities` and `task.search` carry a null
subject: none is about one record, and naming one would make "who read this
record" false.

**`task.search` puts the caller's scope in the statement that finds
candidates** (ticket C1). The body is `{ query }`: up to 200 characters with at
least one word of letters or digits in them, else `FIELD_VALUE_INVALID` 422
naming `query`. The first eight words reach the index, each as a prefix, all of
them required; nothing else of the query reaches `to_tsquery`. `heldScopes`
(`authority/held-scopes.ts`) asks the grant model's own live expression which
`task:read` scopes the caller holds. The statement is handed the whole business
or the named records, and never reads a task outside them into the process.
The answer is `{ ok: true, hits: [{ id, key, title }] }`, at most 20, with no
count; `[]` means nothing in scope matched. A member holding no `task:read` is
refused `SCOPE_NOT_GRANTED` 403, never answered with an empty list. An external
party is refused `SCOPE_NOT_GRANTED` too, before anything is read: the portal
has no search until a client search is designed. `searchTasks`
(`reads/search.ts`) is the one function every caller of the index uses.
`tests/reads/search.test.ts` holds it. A server caller (the ledger's search,
MP-8-4) may pass `limit`, a whole number from 1 to 500, refused
`FIELD_VALUE_INVALID` naming `limit` otherwise before anything is read; its
answer adds `more`, whether the caller's own matches go past the limit, taken
from the same scoped statement. The `task.search` read passes none and stays
at 20 (`tests/reads/c1-search-past-cap.test.ts`).

One set is the exception: a person's own preferences are saved, read and
dismissed without an audit event (CS-2.8, MP-2-11a, MP-2-11). A successful
`preference.save`, `preference.read` or `preference.dismiss_tip` writes none,
and a refused one is audited like any other. The surface row's `audited: false`
says so; nothing else skips the chain.
A preference value containing a NUL or an unpaired surrogate, including in a nested
key, is refused `FIELD_VALUE_INVALID` naming `value` before it reaches storage.
Availability reasons refuse the same characters, naming `reason`.

**One browser page's saves keep their order** (#716). `preference.save` and
`account/availability` read the header `X-Ops-Astro-Save-Order`:
`<page>.<number>`, a lower-case UUID the page made for itself and the save's
number on that page, a whole number from 1. A save that arrives after a later
one of the same page, for the same key, is answered as applied and left out, so
a save whose answer was lost never replaces the choice that followed it. Saves
of different pages, and a save with no order, are kept in the order they arrive.
A header that is not an order counts as none and is never a reason to refuse.
The row keeps the marks of the 64 pages that saved it last
(`save_marks`, 20261227111000); a save with no order takes no place among them.
It is a header because a server from before it refuses a body field it does not
know, and ignores a header.

**The layout is four keys of the one store** (MP-2-3, MP-3-2, MP-3-3):
`rail.width`, `dock.width` and `dock.sheetHeight` take a whole number of pixels
from 1 to 10,000, and `rail.collapsed` takes `true` or `false`.

**Guided tips are two keys of the one store** (MP-2-11). `tips.enabled` takes
`true` or `false` through `preference.save`. `tips.dismissed` holds one entry
per dismissed tip, `"<page>#<tip>": <version>`; a save of it takes only `{}`,
which is the reset. `preference.dismiss_tip` takes `{ page, tip, version }` (a
route id, a tip id of lower-case words and `-`, each up to 64 characters, and a
whole number from 1) and merges that one entry into the caller's own row in a
single upsert, so a dismissal made at the same moment on another device is
kept. A tip not already held is refused `FIELD_VALUE_INVALID` past 500. A tip
shows unless tips are off or its entry holds its current text version
(`tipShown`, `packages/core-wire/src/tips.ts`), so a rewritten tip comes back.

A `task.duplicate` entry (MP-4-8) also carries `duplicatedFrom`: the task it
was duplicated from, for a reader who holds read on that task now, and null
for anyone else, an agent included (`historyOf`, `reads/task-history.ts`). A
person of the new task's client learns that it was duplicated, not from where.
`settings.read` and `session.capabilities` carry a null subject: neither is
about one record, and naming one would make "who read this record" false.

**Show finished subtasks is a key of the one store** (MP-4-4, CS-4.27).
`subtasks.showFinished` takes `true` or `false` through `preference.save`;
hidden, the default, is no row. The task page and the dock panel read it once
and save each change; a reader the store refuses keeps the choice for the view
and sends no save.
The dock panel's trail fold is another (MP-4-8): `history.showTrail` takes
`true` or `false`; folded, the default, is no row.
The to-do list's sort is another (MP-7-1, CS-7.24): `todos.sort` takes
`{ key, direction }`, `key` one of `task`, `due` or `priority` and `direction`
`asc` or `desc`, and nothing else; due, earliest first, the default, is no row.

## Open items

Named so they are not read as settled:

- **No exported share operation.** `shareRecord` issues an external party's
  share, but no route calls it; the seed and the tests do. See "Who is
  calling".
- **The heartbeat's 8-hour lifetime cap has no HTTP case.** It is enforced in
  SQL (`core-runtime/src/heartbeat.ts`).
  `tests/runtime/schedules-heartbeat.test.ts` reaches it through the agent
  entry point by moving the lease's `acquired_at` back on the database clock.
- **The decision read's limits.** On v1 and v2 rows the fields outside
  `signedFields` are covered only by the unkeyed link, so a writer with owner
  access who recomputes every later link can change them undetected. Removing
  the newest decisions in a business still leaves a shorter chain that
  verifies; only the gate and lineage checks stand against it. The key
  resolver holds one key: rows under an earlier key id fail the read.
- **An agent comments in the `internal` audience only.** The `task.comment` row
  passes `AGENT_AUDIENCES` (`commands/tasks-comment.ts`) to `writeTaskComment`,
  which refuses `client` as `AUDIENCE_NOT_PERMITTED`. An agent credential
  (API-2) reaches `commentOnTask` as its agent and gets the same set. This is
  Nathan's ruling (OWNER-CARD section 6), not an open item.
- **One lane choice awaits root or owner confirmation.** The heartbeat bounds are 1 hour a beat and 8 hours in total
  (`MAXIMUM_RENEWAL_SECONDS` and `MAXIMUM_LEASE_LIFETIME_SECONDS`,
  `core-runtime/src/heartbeat.ts`). Root ruling 6 at dd30aa8 covers bare agent
  calls and replay only, and does not confirm them.

## Verifying it

`node scripts/local/verify-slice.mjs` signs in through the local GoTrue with
the seeded passwords and walks create, assign, start, complete, reopen and edit.
Each write after the create passes only when a read straight after it shows
the change at the revision the write answered, and the created task's state is
read before anything moves it. Then it walks the refusals: a foreign business
writing a real and a fabricated id with their bodies and timings compared, a
login with no membership, a replayed operation identity, a reused one, a stale
revision, generic writes to protected fields, a spoofed system field, and a
body and headers carrying an actor and a business that reach nothing. One line per case with the status and the code it observed;
a case that cannot run yet prints `unrun` with its reason.

## The second factor and the money step-up (C59)

The sign-in adapter (`apps/api/auth/supabase.ts`) passes the provider's
assurance through beside `sub`: the level (`aal`), and from `amr` the time of
the session's first sign-in (the earliest first factor) and of its latest
second factor. A refresh carries the
`amr` times unchanged, so the factor time is never renewed by one. A claim the
adapter cannot read is the lowest level, `aal1` with no factor time.

Login resolution refuses `AUTH_SECOND_FACTOR_REQUIRED` 401 when the sign-in
login has a verified second factor and the sign-in is below `aal2`. The factor
is the login's: verified through one business, it is required in every
business the login reaches, and removing it clears it in every one
(`ops.second_factor_subjects`, 0064, keyed by SHA-256 digests of the subject
and the provider's factor id). That holds on every person route except the
three below, which are how the sign-in gets its code.

A command whose declared key is in the money set (every `billing` key,
`offer:decide`, `mandate:manage`, `spend:decide`) is judged once, in
`prepare.ts`, straight after its grant check: a team member needs a second
factor verified in the last 60 minutes, a client a sign-in in the last 60
minutes, or it is refused `STEP_UP_REQUIRED` 403. A client's refusal names
`sign_in` and its first fix is "Sign in again with your password, then
retry."; a team member's names nothing and asks for the code from the
authenticator app. The web app asks the client for their password and signs
in again (`WEB.md`). The refusal applies nothing and the register keeps nothing
for its `operationId` (`unheld` in `commands/envelope.ts`), so the same
operation sent again once stepped up is judged afresh; a stored success the
same check withholds from a stale sign-in, or from a factor time ahead of the
database clock past its 60-second skew, is released under its own operation
once the check passes, and never applied again. While the business setting
`money_step_up_required` is `false` a live session is enough; only
`settings:manage` switches it, through `settings.set_money_step_up`, which is
judged the same way when switching it off, whatever the setting holds, so a
stale sign-in cannot switch the step-up off to move money. Switching it on
asks nothing, so a person without a factor can always turn it back on. An agent
credential never holds a money key (`credential.issue` below), so none is
judged later on an agent's behalf. Settings ▸ Access marks each such key
in a person's preview (`access.read`'s `stepUp`) by the same predicate,
`asksMoneyStepUp` (`authority/step-up.ts`), so the setting moves both at once.
The four-eyes threshold is one of these: `settings.set_four_eyes_threshold`
asks `spend:decide`, not `settings:manage` (MP-2-11).

A person's own factor has three routes on the person prefix only. Each is
served only when the composition root passes a `factors` provider
(`apps/api/auth/factors.ts`, GoTrue's MFA endpoints called with the person's own
bearer). Each writes one audit event, applied or refused, named by the act.
`enrol` is refused `FACTOR_ALREADY_ENROLLED` while the login holds a verified
factor through any business it reaches (0064), not only this one, and so is
`verify` on an enrolment here not yet completed, without asking the provider.
`remove` works where the factor was verified: another business holds no verified
factor of its own and answers `FACTOR_NOT_ENROLLED`. Replacing the app is a
`remove` with a code from the old one, then a new `enrol`; the web app opens
the removal when `enrol` answers `FACTOR_ALREADY_ENROLLED` (`WEB.md`).

| Route                    | Body                   | Answer                                                                                                                   | Refusals                                                                                                                                                                                                      |
| ------------------------ | ---------------------- | ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/account/factor/enrol`  | `{}`                   | `{ factorId, qrCode, secret, uri }`, shown once                                                                          | `FRESH_SIGN_IN_REQUIRED` 403 (no password sign-in in the last 60 minutes), `FACTOR_ALREADY_ENROLLED` 409, `VERSION_STALE` 409 (a newer enrolment recorded first), `PROVIDER_ANSWER_INVALID` 502               |
| `/account/factor/verify` | `{ code }`, six digits | `{ accessToken, expiresIn }` at `aal2`, never the provider's refresh token; completing an enrolment adds `otherSessions` | `COMMAND_BODY_INVALID` 400, `FACTOR_NOT_ENROLLED` 409, `FACTOR_ALREADY_ENROLLED` 409, `SECOND_FACTOR_INVALID` 422 (recorded as the failed attempt), `SECOND_FACTOR_LOCKED` 429, `PROVIDER_ANSWER_INVALID` 502 |
| `/account/factor/remove` | `{ code }`, six digits | `{ removed: true, otherSessions }`                                                                                       | `COMMAND_BODY_INVALID` 400, `FACTOR_NOT_ENROLLED` 409, `SECOND_FACTOR_INVALID` 422, `SECOND_FACTOR_LOCKED` 429, `PROVIDER_ANSWER_INVALID` 502                                                                 |

Five wrong codes in fifteen minutes answer `SECOND_FACTOR_LOCKED` 429 on
`verify` and `remove` without asking the provider, so a caller holding only the
password cannot walk the six digits. The count is the login's, through every
business it reaches, since the provider holds one factor per login. Codes sent before a reset of
the login's factor (`access.reset_factor`) no longer count. The check
before a code goes to the provider takes the login's lock (a transaction-scoped
advisory lock on its subject's digest), counts the codes the login sent in the
window that the provider has not proved good (wrong ones, ones still at the
provider, and ones it answered `slow`, `unreachable`, `malformed` or
`oversized`, which it may still have checked), and, passing, records the code as sent before it commits, in
`ops.second_factor_codes` (0072) and as `account.factor_code_sent` in the
business's audit chain: requests sent at once, in any business, count each
other, and at most five codes reach the provider. Otherwise the check writes an
audit event only when it refuses; the act's own event is written after the
call, beside the record it changes, and carries the sent code's id as its
`operation_id`; a code the provider proved good is recorded as answered there
too, so it stops counting, and a provider fault on the code leaves it counted. GoTrue served under a path (`/auth/v1`) is called
under that path. The record step locks the login (a transaction-scoped
advisory lock, `second-factor-subject:` and its subject's digest), then the
person's own row (`for no key update`), so two tabs enrolling at once queue.
An enrolment replaces only the unverified factor it started from: one recorded
after it started (another tab's) stays the factor the first code completes, and
this one is refused `VERSION_STALE`, its provider factor reported as an
`account.factor_orphaned` event. One live factor remains. Two businesses
completing enrolments for one login at once queue too: the later is refused
`FACTOR_ALREADY_ENROLLED`, and the factor the provider has just verified for it
is removed there, best effort, so the login holds one verified factor.

A code that never reaches verification spends no wrong-code allowance. Failed
challenges answer `PROVIDER_ANSWER_INVALID` with `unsent`; failed or empty
lookups of a factor held elsewhere also release that attempt. Settlement uses
the login's codes lock and does not depend on the session still being active.
The refused audit event commits first. If settlement fails, the reservation
stays counted. Once verification starts, uncertain answers and verify-step
rate limits still count.

`PROVIDER_ANSWER_INVALID` names only the kind of fault (`malformed`,
`oversized`, `slow`, `unreachable`, `refused` or `unsent`), never the provider's words.
The authenticator secret is in the enrol answer and nowhere else: not a log,
not an audit event, not the `second_factors` row.

A factor change (the first good code completing an enrolment, or a removal)
ends the person's other sessions (C58): here, in the change's own
transaction, then at GoTrue with `POST /logout?scope=others` and the `aal2`
session the code has just raised, the one kept. `otherSessions` is
`{ ended, signedOutAtProvider }`. A later code on a verified factor is a
step-up and ends nothing. A password change is made in the browser straight
with GoTrue; the sign-in surface ends the other sessions after it with the
route below.

A person's own sessions have three more routes beside these, on the person
prefix only, each with the body `{}` (anything else is `COMMAND_BODY_INVALID`
400). The list is the distinct sessions this business has served the person
in the last 12 hours, less the ended ones (GoTrue gives a person no list of
their own); nobody else's is ever read.

| Route                          | Answer                                                                                      | Served at                        | Audit event                   |
| ------------------------------ | ------------------------------------------------------------------------------------------- | -------------------------------- | ----------------------------- |
| `/account/sessions/list`       | `{ sessions: [{ sessionId, current, firstSeenAt, lastSeenAt }] }`, newest first, at most 50 | a full sign-in                   | none (a read of one's own)    |
| `/account/sessions/end-others` | `{ ended, signedOutAtProvider }`                                                            | a full sign-in                   | `account.sessions_end_others` |
| `/account/sessions/sign-out`   | `{ ended, signedOutAtProvider }`                                                            | any sign-in, before the code too | `account.sign_out`            |

Ending is recorded first, with its audit event, so the ended sessions are
refused from the commit. Then GoTrue's `POST /logout` is asked, with
`scope=others` or `scope=local` and the person's own bearer. Only a 204 with an
empty body counts as done; a 200, any body, a refusal, a redirect (never
followed), an oversized or slow answer is `signedOutAtProvider: false`, the
local end stands, and asking again is safe. The provider's words go nowhere.

In the web app, Settings ▸ General's "Your sessions" panel calls the first two,
ending the others only once confirmed, then listing again; it draws no session
id (`apps/web/src/screens/settings/sessions.tsx`).

`POST /api/password/set` with `{ token, password }` sets a new
password with a reset link's one-time token (C40, ORCH77-C40B,
`setPasswordByToken`, mounted by `mountPasswordSet` with the deployment's
businesses and the broker; `main()` mounts it only with `PASSWORD_SET=on`
and `PASSWORD_SET_CREDENTIALS_FILE`, custody holding the provider's service
key for the issuer alone, its admin route under the issuer's own path; the
hosted function uses the [auth-admin Edge Function](AUTH-ADMIN.md), which holds
the key and consumes the API's one-use dispatch receipt). No provider
session is read, trusted, opened or answered: the token is the authority, and
no cookie or bearer is read or set. A token is 32 random bytes, base64url,
kept only as its SHA-256 in `password_reset_tokens` (20261005144947), for one
login of one business, good for 30 minutes and spent once. The reset asks
for one is C40 P2. An invited login's first password uses the same route:
once the endings loop has made the login at the provider, it owes one
`first_password_links` row (none for a login an access ending names), and the
mail unit's invitation pass mails it through custody's `email.send` as a
token good for 72 hours, linked to `/password/#<token>`. A link is mailed
again only while every token of it provably never left (each failed with
nothing sent) and no reset token of the login was spent, at most five
tokens; the mint holds the login's lock, as a set does, and the database
keeps one unspent token per link. The spend holds the business's access lock shared before the
login's, and refuses a token whose login an access ending names; custody then
sets the password only once admitted by a transaction that holds that lock
shared and finds no ending, so an ending that commits after the spend sets
nothing (401 `RESET_LINK_INVALID`, the token spent). The token is found by `password_reset_token_find`, a
narrow security definer function the application group alone runs (the
business and the token's id for a hash exactly one business holds), then
read in its own business. A login with a live verified second factor in any
business is 403 `RESET_NEEDS_SUPPORT` (ORCH77-C40MFA), whatever code the body
carries: refused before anything is spent, so the token stays live and the
password and every session stay as they were; support resets it. A fault
reading where the login stands is 503 `RESET_UNAVAILABLE`, never a set, and a
login the token's own business no longer admits is 401 `RESET_LINK_INVALID`
(read before the locks and not again, a decided risk: a person deactivated
there in that moment still resets). Then, under the access lock shared and
C59's login lock (the one a factor's verification takes) and the token's
row lock, the token is read again at that moment: spent or past its life is
401 `RESET_LINK_INVALID`, and a factor verified meanwhile is 403
`RESET_NEEDS_SUPPORT` with nothing spent. Otherwise every live token of the
login is spent and the reset's window opens (`ops.subject_resets`,
20261005144947), under the login's session-ending key, so a write that read
one of its sessions live commits first (C52-A): every session of the login, in
every business, is ended up to
the moment the window settles, and until then up to five minutes on. The
password is set at the provider through custody under the catalogued
`auth.update_user_password` (`PUT /auth/v1/admin/users/{id}`, the service key
held by custody alone, whose `auth` destination lists that route and takes no
POST, `post: false`; the answer must name the same user). In each business
the login is mapped in, one transaction, holding the login's session-ending
keys first, ends the sessions seen there, so a factor change there that holds
them commits first (C52-A). Last,
whatever happened, one transaction in the token's business, holding the login's
session-ending keys first, settles the window
(`clock_timestamp()`; a sign-in after it is served) and, only when the
password was set and every business's ending committed, audits
`account.password_changed` there, once, as the person that business maps. The
other businesses keep their ended sessions (`ended_sessions`) and no audit
row, so a failure anywhere, in any business's ending, at the provider or in
that last transaction, audits nothing anywhere (ORCH81 C40AUDIT).

A sign-in is stamped by the provider's clock, which may run up to 60 seconds
ahead. So the window settles no earlier than the whole second after the
provider set the password, read from its answer's `updated_at`
(20261223080000), and the reset answers once that second has passed. When the
answer carries no such time, or one more than 60 seconds from the database's
clock, the reset ends the login's sessions as a failed one does, and a sign-in
in the following minute is refused.

The answer is 200 `{ passwordSet: true }`. A token that is not live
(unknown, out of shape, spent, past its 30 minutes, of a login no business
maps) is 401 `RESET_LINK_INVALID`. A password outside 12 to 72 bytes is
400 `PASSWORD_INVALID`, a body that is not a JSON object holding the token and
password as strings 400 `RESET_MALFORMED`, and one over 1 KiB 413
`RESET_TOO_LARGE`. Of two requests on one token at once, one sets the
password and the other is 401. A password the provider refuses itself (its
422: weak, leaked, the same as before) is 422 `RESET_PASSWORD_REFUSED`: the
token is spent, so choose a different password and ask for a new link. Any
other provider fault or wrong answer is 503 `RESET_UNAVAILABLE`; anything else
failing is 503 `RESET_FAULT`. A reset that fails after the token is spent
ends every session of the login again, a sign-in made while the provider was
asked included, even when the database fails before the window settles, and
audits nothing. Answers carry a code alone; nothing is
logged. No limit holds the route's rate yet.

## The operations view and privacy incidents (C55)

`operations.read` answers `{ ok, unattended, privacyIncidents, breachRunbook, securityAlerts, serviceHealth, errorSink, lastTestedRestore }`
to a holder of `operations:read` (install default: the owner and administrators). It is
never an agent's: on the agent prefix it is `DELEGATION_EXCLUDES_OPERATION` 403. Each incident carries its day-0 facts, its status and `assessBy`, 30 days
after `foundAt` (the breach runbook's assessment limit), most recently found
first, at most 200. The clock starts at `foundAt`, day 0, whenever the record
was made. `overdue` is true while an incident is open past `assessBy`, judged
on the database's clock (C81 breach drill). `breachRunbook` is what every
incident record links to: the breach runbook published most recently, as
`{ version, digest, publishedAt, body }`, or `null` until one is published.
The runbook's evidence link (`/settings/operations/?runbook=<v>&digest=<sha256>`)
sends `runbookVersion` and `runbookDigest`, both or neither (one alone is
`FIELD_VALUE_INVALID` 422 naming the other): `breachRunbook` is then that
published version while its words have that digest, and `null` otherwise.
`unattended` is INB-1's list, read for the same caller: exactly what
`inbox.unattended` answers them, built by the same read (no second list).

**Security alerts (TR-SEC-9).** `securityAlerts` lists the alerts S0-2's
forwarder raised, newest first, at most 50, each `{ kind, at, concerns }`:
the alert's kind, the time it was raised (ISO 8601) and fixed plain words for
what it concerns (`An alert of an unknown kind` for a kind the view has no
words for). It is read from the forwarder's log (`ops.security_alert_log`,
0069), written in the pass that raises the alert, so an alert stays listed
after the sink took it and its `ops.api_alerts` row is gone. No id, scope,
business, person, secret or record content is in it. An alert names no
business and the detector counts every business's signals together, so the
list is the installation's: only the business that operates it
(`ops.installation.operator_business_id`) reads it, and every other business,
or every business while none is set, reads `[]`.

`lastTestedRestore` is `{ at, stale }`: `at` the date of the last successful
tested restore (ISO 8601), or `null` while no drill has passed, and `stale`
true once that date is older than the store's restore window
(`backups.settings.restore_days`, the window past which the restore
heartbeat is withheld and the restore alert fires), or while none has passed.
The drill's receipt stays in the backup store, which the API cannot reach; a
pass the store took also stamps the date on the installation's database
(`ops.last_tested_restore`, [DATA.md](DATA.md)), and that is what this reads.
The service-health section is read outside the serving transaction, so the
age alone decides `stale`; nothing here asks the watcher a second time. The
date is installation state, the same in every business's answer, and carries
no business, person, archive or path.

`privacy.record_incident` is the tracked action `privacy incident recorded`,
under `privacy:manage` and never an agent's. Its body is
`{ operationId, whatHappened, foundAt, foundBy, affected, informationKinds }`:
text of 1 to 4000, 1 to 200 and 1 to 2000 characters, `foundAt` an ISO 8601
time no later than the server's clock (with five minutes' drift), and one or
more distinct kinds from `contact`, `identity`, `financial`, `health`,
`credentials`, `client-files`, `other`. A bad field is `FIELD_VALUE_INVALID`
422 naming the field alone; an undeclared one is `COMMAND_BODY_INVALID` 400.
The answer's detail is `{ incidentId, assessBy }`. The envelope audits the act
as a digest; the words are in `privacy_incidents` and nowhere else.

`privacy.draft_breach_notices` (C81 breach drill) is a read under
`privacy:manage`, never an agent's. It takes `{ incidentId, oaic, people,
containment, steps }`: `oaic` a recipient, `people` 1 to 500 of them, each
`{ name, address }` (1 to 200 and 1 to 500 characters, not blank), and
`containment` and `steps` 1 to 4,000 characters. It fills the published breach
runbook's "Template: notice to affected people" once for the OAIC (the runbook
says its statement carries the same content) and once per person, and answers
`{ ok, runbook: { version, digest }, notices }`, each notice `{ to: 'oaic' |
'person', name, address, subject, body }`, the OAIC's first. The date is the
day found on the business's own clock (Australia/Brisbane), never the UTC day;
the kinds are the incident's. It writes nothing beyond its one audit event, which carries no recipient, and
sends nothing: the owner decides what is sent (owner line 54). A recipient or
address missing is `FIELD_VALUE_INVALID` 422 naming `oaic` or `people`, another
business's incident and a made-up one are `NOT_FOUND` 404, no published
runbook is `BREACH_RUNBOOK_UNPUBLISHED` 409, and a runbook with no template, or
one with a placeholder other than name, date, plain description, kinds,
containment and steps, is `BREACH_TEMPLATE_UNFILLED` 409.

**Service health (C34).** `serviceHealth` is the installation's watcher, error
sink and, where switched on, tracing: `{ checkedAt, sources, services }`. It is
read by the API only after the grant check lets the caller in, and outside the
serving transaction, so a refused caller asks no source; a read made in-process
(`executeRead`) carries none. Like the security alerts, it is the
installation's: only the business that operates it
(`ops.installation.operator_business_id`) is shown it, and any other business
is answered with no `serviceHealth`, `errorSink: null`, and no source asked. Each source (`watcher`, `error-sink`, `tracing`)
is `read`, `read-failure` with its fault by kind (`unconfigured`, `refused`,
`malformed`, `oversized`, `slow`, `unreachable`), or `off`: tracing unset is
off, never a failure; the watcher and the error sink are not optional, so unset
is `read-failure` `unconfigured`. Each service a readable source reports is
`healthy`, `service-failure`, `stale` (last seen more than 15 minutes ago,
`HEALTH_STALE_SECONDS`, whatever it said then) or `never-observed`, with
`lastObservedAt`. A source is shown whole or not at all: an answer that throws,
takes over its time limit (3 seconds), or holds one bad entry (an empty or
over-long name, a control character, a time that is no time or more than a
minute ahead) is a read failure, and none of its services is shown. A client's
own site (`scope: 'client-site'`) is that client's and never shown here. The
source's own words go nowhere.

**Error sink link (C55).** `errorSink` is `{ url }`, the sink's web address
from `OPS_ERROR_SINK_URL`, or `null` when that is unset; the API adds it beside
`serviceHealth`, so a read made in-process carries none. The setting holds no
secret and is never derived from `OPS_ERROR_SINK_DSN`, whose user part is the
sink's key: an address that is not https, or that has a user part (a DSN
pasted there), stops the API at start, naming the setting and never its value.

The port is `HealthSource` (`reads/service-health.ts`). Tracing is Langfuse,
`LANGFUSE_HOST`, read at `GET /api/public/health` with no credential
(`apps/api/health/tracing.ts`): one destination, no redirect, a time and a size
limit; `{ status: "OK" }` on a 2xx is healthy, a status word on a 5xx is a
service failure, anything else a read failure. The watcher (UptimeRobot, C29-1)
and the error sink (GlitchTip, C29-3) are their adapters, filled in at the same
port when they land.

Held until their parts land (each placed here as its owner's read, never a
second list): security alerts (S0-2), the last tested
restore (S0-3) and the error-sink link.

## Legal documents (C81)

Each document is a run of versions: `client-terms`, `privacy-policy` (with its
collection notices), `data-handling` and `breach-runbook`. Three tracked
actions, each under `privacy:manage` and never an agent's:

- `legal.draft_version` (`legal document version drafted`) takes
  `{ operationId, document, version, body }`: a version `major.minor` and 1 to
  200,000 characters of words. Its detail is `{ versionId, digest }`, the
  digest being the SHA-256 of the words as stored. A version a document already
  has is `LEGAL_VERSION_EXISTS` 409: a change is a new version.
- `legal.approve_version` (`legal document version approved`) takes
  `{ operationId, versionId, digest }`. The digest is of the words the approver
  read; other words are `LEGAL_DIGEST_MISMATCH` 409, and a second approval is
  `LEGAL_ALREADY_APPROVED` 409.
- `legal.publish_version` (`legal document published`) takes
  `{ operationId, versionId }` and publishes only an approved version:
  otherwise `LEGAL_NOT_APPROVED` 409, and a second time
  `LEGAL_ALREADY_PUBLISHED` 409. A version older, by its major.minor label,
  than one already published is `LEGAL_VERSION_SUPERSEDED` 409.

A bad field is `FIELD_VALUE_INVALID` 422 naming the field alone. A version of
another business and a made-up one are both `NOT_FOUND` 404.

`GET /api/public/b/<businessKey>/legal/<document>` needs no sign-in. It answers
the version of `client-terms`, `privacy-policy` or `data-handling` published
most recently, as `{ document, version, body, digest, publishedAt }`. An
evidence link's `?version=<v>&digest=<sha256>` asks for that published version
instead, answered while its words have that digest. No such business, nothing
published, the breach runbook, any other name, half a pin and a pin naming no
published version with those words all answer `{ code: 'NOT_FOUND' }` 404. The privacy policy's answer also carries
`services`: the overseas-services register's rows in use when that version was
drafted, each `{ service, receives, where, trainsOnIt, contract }`, in the
register's order, and `dataClasses`: the data-class register's classes in use
when it was drafted, each `{ dataClass, purpose, disclosures, retention,
deletion }`, in the register's order.

`GET /api/public/legal/<document>` is the installation's own copy, at an
address that names no business, for the sign-in page's privacy link (#1999
PR 1). It answers what the business route answers for the operating business
(`ops.installation.operator_business_id`) and nothing else. No pointer,
nothing published there and every case above is the same `NOT_FOUND` 404,
never another business's words.

### The client record and grants on Settings ▸ Access (C32)

`client.create` takes `{ operationId, name }` under `record:write`, never an
agent's, and answers `{ clientId }`. `name` is 1 to 200 characters, trimmed; a
name the business already has in any letter case is `CLIENT_NAME_TAKEN` 409. A
client is never renamed or deleted here.

`client.list` (`/client/list`, `{}`) answers `{ ok: true, clients: [{ clientId,
name }] }`: the clients the caller's live grants reach, asked inside the
query. A grant of any key over the whole business reaches every client; a grant
over one client reaches that client and no other, and the answer never counts
the rest. A caller holding no live grant is `SCOPE_NOT_GRANTED` 403; one whose
grants reach no client (a client person on a share) is answered an empty list.
Never an agent's. A team member (owner, admin or member) reads two more facts on
each live client, `industry` (its record's industry, or null where none is set)
and `open` (its open tasks: live, neither completed nor cancelled, counted only
over the tasks that reader may read now, so a grant at the client alone counts
none). One statement judges the client reach and each task's read reach. Anyone
else reads `{ clientId, name }` alone.

`access.grant` takes `{ operationId, holderId, collection, action, clientId? }`
under `access:manage`, never an agent's, and answers `{ grantId }`. `holderId`
is a person of the business with an active membership; `clientId` is a client
of the business, or absent or null for the whole business. `collection:action`
must be a key of the permission key catalogue
(`packages/core-wire/src/permission-keys.ts`); the self-scoped `account`,
`credential` and `preference` keys are never granted. A malformed or unknown
field is `FIELD_VALUE_INVALID` 422 naming it; a person or client not of this
business is `NOT_FOUND` 404 naming `holderId` or `clientId`. The same key and
scope given again answers the live grant already held.

`access.grant_preset` (#2559, Give staff access) takes `{ operationId,
holderId, preset }` under `access:manage`, never an agent's, and answers `{
holderId, grantIds }`. `preset` is `staff`, whose keys are `task:read`,
`task:write`, `time:write`, `task:comment`, `person:read` and `docs:read`
(`ACCESS_PRESETS`, `packages/core-wire/src/permission-keys.ts`). Each key is
given over the whole business exactly as `access.grant` gives it, under the same
access lock, and `grantIds` names each key's grant in that order: a key already
held as a live grant answers that grant, so applying it twice adds nothing.
Each grant shows and revokes on its own. `holderId` must be a staff member
(an active membership as owner, administrator or member); anyone else, another
business's person or a made-up id is `NOT_FOUND` 404 naming `holderId`. An
unknown preset is `FIELD_VALUE_INVALID` 422 naming `preset`. A refusal part-way
gives none of the keys.

`access.revoke` takes `{ operationId, grantId }` under `access:manage`, never
an agent's, and answers `{ grantId, revokedAt, classifiedHolds }` as
`grant.revoke` does, with the same authority-loss classification. A grant not
live in this business is `NOT_FOUND` 404. The last business-wide
`access:manage` of a person who can sign in is `ACCESS_LAST_MANAGER` 409, on
this route and on `grant.revoke`.

`task.set_party`'s `client` must name a client of this business: another
business's or a made-up one is `NOT_FOUND` 404 naming `client`.

### New client onboarding (C41-A)

Four writes, none of them a send, a run or a spend. `record.create` is the one
record-create command (RC-13): it takes `{ operationId, type: 'client', fields:
{ name } }` under `record:write`, never an agent's, makes the client as
`client.create` does (0055's `clients`, the same name rule and
`CLIENT_NAME_TAKEN` 409), and answers `{ recordId, type }`. Any other type, or
any field but `name`, is `FIELD_VALUE_INVALID` 422 naming `type` or `fields`.

`onboarding.start` takes `{ operationId, clientId, templateKey }` under
`record:write` and, in the handler, `task:write` across the business. It lays a
template version out as tasks on that client, one per step, each titled with
its phase, linked to the client (`records.uuid_7`), and recorded with its kind
(agent-run, needs a person, or waits on the client) and the steps it waits for
(`onboardings`, `onboarding_steps`, migration 20261005200007). The templates are
versions in code (`ONBOARDING_TEMPLATES`, `core-records/src/onboarding/template.ts`).
A client has one onboarding: the start claims it first, so a second start, at
once or later, is `TRANSITION_NOT_PERMITTED` 409 and writes nothing. It answers
`{ onboardingId, templateKey, templateVersion, steps: [{ key, phase, kind,
taskId, dependsOn, state }] }`; an unknown template is `FIELD_VALUE_INVALID` 422
naming `templateKey`, and a client not of this business `NOT_FOUND` 404.

`onboarding.step_result` takes `{ operationId, recordId, outcome: 'done' |
'failed', result }` and writes the result onto the step's own task as an
internal system comment, so reading the task shows it. A done step opens the
steps waiting on it; a second failure stops the onboarding and says so on the
task. `task:write` is asked at the step task's own client (`prepare.ts`, the
`target` lookup), and only while the task is still on the onboarding's client,
so a holder scoped to one client writes that client's steps and no other's; an
agent writes the step on the task it is delegated on. An agent records agent
steps only, on both agent paths: under a delegation, and by an API-2 agent
credential, whose call runs as its agent, so its comment's source is the
agent's (`agent:api`), never its person's. A person or client-wait step is a
person's checkpoint, so an agent's result on one is
`DELEGATION_EXCLUDES_OPERATION` 403 naming `kind`, asked under the locks before
anything is written (ORCH79 P12STEPACTOR). A person records a step of any kind. A person's result clears the step's open
item (`closeStepMove`); an agent's withdraws it, naming nobody, which is
reached only by an agent step's task carrying an ordinary `task.assign` item,
since the step's own items are raised on person and client-wait steps alone.
A person's done result also completes the step's task (#4240), through
`task.complete`'s own transition and in the same transaction: an open approval on
the task refuses the result (`GATE_PENDING`), and the step and the task both stay
unfinished. The task's history shows it as `task.complete`. One completed already
is left as it is, and its step still takes its result. One an agent holds
completes too, without a stop at Needs review: the person's result is the review.
The step's own task is completed on the `task:write` its result was asked with, at
the step's client, asked again once its subtasks are held. Each unfinished subtask
is asked on its own, as `task.complete` asks it: one out of the person's reach
refuses the result, and nothing is written.
An agent's done result
leaves the task for a person to complete.
It answers `{ step, outcome, opened, stopped }`;
`FIELD_VALUE_INVALID` 422 names `recordId`, `outcome` or `result`; a task that
is no step here, or is in the trash, is `NOT_FOUND` 404, as `task.comment`
answers a trashed task; a step of a stopped or finished onboarding is
`TRANSITION_NOT_PERMITTED` 409 naming `state=stopped` or `state=done`, and a
step still waiting, already closed or stopped is that 409 naming its own state.

`onboarding.read` takes `{ clientId }` and answers `{ ok: true, clientId,
clientName, onboarding, templates, mayRecord,
mayRestart }` (#4199), `onboarding` null for a client whose onboarding was never started,
else `{ onboardingId, templateKey, templateVersion, state, steps }`, the steps
in template order, each `{ key, taskId, title, phase, kind, dependsOn, state,
failures, ownerPersonId, result }`. `ownerPersonId` is whose move a ready person or client
step is, `result` the last one written on its task. It asks what `task.todos`
asks for a client: `task:read` across the business, by a team member who reaches
that client; an id out of reach is `NOT_FOUND` 404. A step whose task is in the
trash or on another client is left out. It is never an agent's. `templates` is
what the caller may start one from (#4236), each `{ key, version, title, phases,
tasks }`: empty once the client has an onboarding, for an archived client, and
for a caller without `record:write` and `task:write` across the business.
`mayRecord` is whether the caller may record a step's result (#4238): `task:write`
at that client, and only while the onboarding is running. `mayRestart` is the same
key once it has stopped (#4239).

`onboarding.restart` takes `{ operationId, recordId }`, the task of the step that
stopped the onboarding (#4239), and answers `{ step, ready }`. The step is ready
again with no failures against it, the onboarding runs, and each ready person or
client-wait step is parked with its owner again. It says so on the task as an
internal system comment, which is never a step's result. It asks `task:write` as
`onboarding.step_result` does, under the same locks, and is a person's act, never an
agent's. One that runs or is finished, or a step that did not stop it, is
`TRANSITION_NOT_PERMITTED` 409; a task that is no step here, in the trash or on
another client is `NOT_FOUND` 404.

A result is content on its task (S0-5): it locks the onboarding, then its
steps, then every step's task in id order (`lockStepTasks`), then reads its own
task again under that lock and asks whether it is still on the onboarding's
client and out of the trash. A task moved to
another client or trashed meanwhile is `NOT_FOUND` 404 and nothing is written;
a move after a result is `CLIENT_LOCKED` 409. The result waits on the
onboarding's lock after its authority was asked, so it asks again once the lock
is held (`onboarding-authority.ts`): a person's or an API-2 credential's task
grants are held for share before the lock, so a revocation that comes after
waits for the result, and `task:write` at the step's client is asked at the
clock under the lock, so a grant revoked or lapsed during the wait is
`SCOPE_NOT_GRANTED` 403; a delegated agent's delegation is read `for share`
under the lock, and one revoked or lapsed during the wait is
`DELEGATION_NOT_LIVE` 403. Either refusal writes nothing.

A person or client-wait step that opens is parked with an inbox item
(`assignment`, on the step's task) to whoever owns its move: the task's
assignee, else the person who started the onboarding. Assigning or unassigning
the task parks it again under that rule and withdraws any open `assignment`
item held by someone other than its owner or assignee (`reparkStepMove`, from `task.assign`
and `task.set_party`); moving the task to another client parks nobody and
withdraws every open `assignment` item on it but the assignee's. A done result closes the
item (`closeStepMove`); a first failure leaves it open, since the step is still
ready. A step that opens while its task is in the
trash is parked with nobody, and is parked under that rule when `task.restore`
brings the task back (`parkRestoredSteps`). The second failure, which stops the
onboarding, withdraws the open `assignment` item on the task of each ready or
stopped step still on the onboarding's client (`withdrawStepMoves`), since no
step of a stopped onboarding takes a result. The agent step's run and its gate, and the
client email's draft and its one send path, are not built here;
`tests/onboarding/c41-a-held.test.ts` holds each by name. S0-5's first-client
gate runs on all four commands, each classed `client-data`: after authority on
the person path (`envelope.ts`) and after the delegation's answers on the agent
path (`agent-envelope.ts`), before any write. Its named `C41-A gate refusal`
case is held there too.

### A client's privacy settings (C60)

`client.set_privacy` takes `{ operationId, clientId, modelEgress, providers,
handlesHealth, noAgentEdits, requestedBy?, requestedOn?, requestLink? }` under
`privacy:manage` on that client (a grant over the whole business or over that
client), never an agent's, and answers `{ clientId }`. Every setting is sent
each time; a new client has all four off. `providers` names each of `claude`,
`chatgpt` and `replay` (the tests' stand-in, not a cloud model) at most once,
and none while `modelEgress` is false. Switching model use on (off to on, or to
other providers) takes the client's written request in the same command:
`requestedBy` (1 to 200 characters), `requestedOn` (`YYYY-MM-DD`) and
`requestLink` (1 to 2000); without all three it is `CLIENT_REQUEST_REQUIRED`
422, and a request sent with any other change is `FIELD_VALUE_INVALID` 422
naming `requestedBy`. A request is kept with what came of it, and kept when the
switch is refused: a cloud provider is `LOCAL_MODEL_REQUIRED` 501 ("personal
information stays out of cloud AI until a local model exists", owner line 72),
a client that handles health information `CLIENT_HANDLES_HEALTH` 409, and a
provider with no assessed row in use on the overseas-services register
`PROVIDER_NOT_ASSESSED` 409. A malformed field is `FIELD_VALUE_INVALID` 422
naming it. A client of another business answers as a made-up one: `NOT_FOUND`
404 to a business-wide holder, `SCOPE_NOT_GRANTED` 403 to a holder over one
client, as another client of the same business is. `access.read` carries
`clientPrivacy`, each client's `{ clientId, modelEgress, providers,
handlesHealth, noAgentEdits }`, and never the written requests.
`checkClientEditRun` (core-records) is the one check an edit run calls (C77,
C78): `CLIENT_NO_AGENT_EDITS` while "no agent edits" is on, else
`checkClientModelUse`'s answer for the run's provider.

### A client's AI permission

`client.ai_permission { clientId }` returns the choice and request history to
that client's bound live login, or to a teammate whose live grants reach the
client. Agents cannot read it. A client outside that reach, a foreign client
and a fabricated identifier all return `NOT_FOUND` 404 without permission
or request data. The same refusal applies to a teammate holding no grants.
An identity outside the business is still refused at business admission with
`AUTH_NO_MEMBERSHIP`. The read holds access authority through its response,
so login revocation waits for an already admitted read.

### A client's site and pages (#2316)

`client.bind_site` takes `{ operationId, clientId, repository, defaultBranch,
project, pages }` under `operations:manage` on that client (a grant over the
whole business or over that client), never an agent's, and answers
`{ clientId }`. It binds the client's site through `bindPartySite`
(docs/local/DATA.md): `repository` is `owner/name`, stored in lower case;
`defaultBranch` and `project` are one plain name each (letters, digits, `.`,
`_` or `-`); `pages` is 1 to 50 `{ pageUrl, path }`, each address once, an
exact `https` address with no sign-in details or fragment, and the page source
under `src/pages/`, an `.astro` or `.md` file, as the site runner reads its
configured site. A malformed field is `FIELD_VALUE_INVALID` 422 naming it. A
page the site holds already stays as it is, and a page not named stays bound,
so the same bind again changes nothing. A repository or project bound to
another site in the installation is `SITE_BOUND_ELSEWHERE` 409, a page bound to
another site of the business `PAGE_BOUND_ELSEWHERE` 409, and new providers while an
open correction holds the site `SITE_UNDER_CORRECTION` 409; none names the
other holder. A client of another business answers as a made-up one, as
`client.set_privacy`'s does, and so does an archived client (`NOT_FOUND` 404,
#3822): send `client.unarchive` first. Nothing reaches a client: the site runner acts
only on the site it is configured for, and captures no client page until the
capture pool's reviews are recorded.

### Archiving a client (#2209)

`client.archive` and `client.unarchive` take `{ operationId, clientId }` under
`record:manage` over the whole business (a grant held at one client does not
reach it), never an agent's, and answer `{ clientId }`. Each is its own tracked
action, audited with the actor. `client.archive` locks the client's row, counts
its open tasks (live, in a state neither completed nor cancelled) and, with
none, sets `clients.archived_at` and `archived_by_actor_id`; with any it is
`CLIENT_HAS_OPEN_TASKS` 409 naming the count, and writes nothing. An archived
client leaves `client.list`; `access.read` still carries it, marked
`archived: true`, and Settings ▸ Access offers it in neither picker; a task
already linked to it still names it. No task is linked to an archived client:
a client-field write, `task.duplicate`, `onboarding.start` and
`client.bind_site` answer it as `NOT_FOUND`, as they do a made-up client, and `task.create` under a parent
linked to it is `NOT_FOUND` on `client` (a subtask carries its parent's client). `client.unarchive` clears both columns. Archiving an archived
client is `CLIENT_ALREADY_ARCHIVED` 409 and unarchiving a live one
`CLIENT_NOT_ARCHIVED` 409. A client of another business answers as a made-up
one. A client is never deleted.

### A client's facts on its record (#2642)

Every client has a record of the `client` type that shares its id (DATA.md).
`record.get` takes `{ recordId }`, a client's id from `client.list`, and
answers `{ ok: true, record: { recordId, name, revision, archived, fields } }`:
each field of the business's client type, in the preset's layout and then by
label, with its `key`, `label`, `format` (`text`, `long_text`, `abn`, `email`,
`url`, `phone`, `date`, `money`, `person`, `number` or `flag`) and `value`
(null when not set). Billing email, owner and lifecycle also carry `history`,
their last ten changes newest first, each `{ from, to, by, byKind, at }`. A
caller holding no grant is `SCOPE_NOT_GRANTED`; a client the caller's grants do
not reach, an id of another business, of a task or of nothing is `NOT_FOUND`.
An archived client's record reads, marked `archived: true`.

`enquiry.list` takes `{ clientId }` and answers `{ ok: true, clientId,
enquiries }` (#3342): the messages a form outside the app sent about that
client, the newest 50, each with when it came, why it stands there (`matchedBy`:
`new`, `email`, `phone` or `name`), what was typed, its source and attribution, and the
form's further answers. The reach is `record.get`'s, for the team alone; it is
never an agent's, since a stranger wrote the words. The answers on ABN status
and yearly turnover go to a holder of `billing:manage` over the whole business;
anyone else gets those questions in `withheld` and never the answer.

`form.list` and `form.get` (`{ formId }`) read the forms made in the app for a website (#4204),
under `settings:read` on the business. `form.get` answers the draft, the fields it still lacks in
`missing`, and every published version, the newest first. The changes are `settings:manage` on the
whole business, never an agent's: `form.create` (`{ name }`), `form.save_draft` (`{ formId,
expectedRevision, name, draft }`, the whole draft each time), `form.publish` (`{ formId,
expectedRevision }`), `form.close` and `form.reopen` (`{ formId }`). A save or a publish at an old
revision is `VERSION_STALE` and writes nothing. A wrong part of a draft is `FIELD_VALUE_INVALID`,
named as `draft.questions.0.choices` is. A publish that lacks a privacy notice, another contact, words
of thanks or a website is `TRANSITION_NOT_PERMITTED`, naming each.

`record.update` takes `{ operationId, recordId, expectedRevision, fields }`
under `record:write` asked at that client (a grant over the whole business or
over that client), and answers `{ recordId, type: 'client', version, fields }`
naming the fields that changed, never a value. `fields` maps field keys to
values; `null` or `""` clears one. Each value is checked by its field's format:
an ABN is 11 digits passing the ATO check digit (stored without spaces), an
email has one `@` and a dotted domain, a website is an `http` or `https`
address with a dotted host and no sign-in details (`https://` added when typed
bare), a phone number 6 to 15 digits, a date `YYYY-MM-DD`, money dollars and
cents from 0, an owner a member of the team, text one line of at most 500
characters and an address at most 1,000. A bad value is `FIELD_VALUE_INVALID`
422 naming the field, and a key the client type does not have is refused by
name. The client's row and its record are locked and `expectedRevision`
compared: a record saved since is `VERSION_STALE` 409 (`revision=n`). An
archived client is `CLIENT_ARCHIVED` 409. No `recordId` is `FIELD_VALUE_INVALID`
422 naming it; an id of another business, of a task or of nothing is
`NOT_FOUND`. All or nothing: a refusal writes no field. Each changed field's old and new value is kept (`record_field_changes`).

An agent reaches `record.update` under a delegation minted for that client
record (`purposeScope` the record, `record` among its collections and `write`
among its actions), or under a standing credential (API-2) a person issued with
`record:write` ticked. A delegation minted for another client or a task is
`DELEGATION_OUT_OF_PURPOSE`. A client with "no agent edits" on is
`CLIENT_NO_AGENT_EDITS` 403 to either, whatever the delegation or credential
says. Both are client data, so the first-client gate stands in front: shut,
either is `GATE_SHUT`.

A client's contacts (#2644) are people linked to its record. `record.get` also
answers `contacts`: each live contact, the main one first, as `{ personId,
name, role, isMain, email, phone, lines, revision, startedAt }`, `lines` the
person type's fields in order with their labels. Five writes keep them, each
`record:write` asked at the client (party scope), each client data behind the
first-client gate, and none makes a login, a membership, an acting identity or
a grant for the person:

- `record.create` with `{ operationId, type: 'person', clientRecordId, fields,
main? }` adds a contact: a person, their person record, their email and phone
  as observations entered by hand, and the link carrying `role`; `main: true`
  makes them the main contact. It answers `{ type: 'person', clientRecordId,
personId, fields, main }`. Without `clientRecordId` it makes a client, as
  before; `clientRecordId` with any other type is `FIELD_VALUE_INVALID`.
- `record.update` with `{ operationId, recordId, clientRecordId,
expectedRevision, fields }` changes a contact's card, the person as
  `recordId`, as one version of the person record: `VERSION_STALE` 409 when it
  moved. A changed email or phone retires the old address and keeps it; each
  changed line's old and new value is kept (`record_field_changes`). An address
  another person already has is observed on this one too, never merged.
- `record.unlink`, `record.link` and `record.set_main_contact` take `{
operationId, recordId, contactRecordId }`, the client record and the person
  (`record.link` also `role`): unlink ends the link and keeps the person and
  their addresses; link brings back a person this client held before (only
  one); set main moves the mark, one main per client, two moves at once
  landing one after the other.

`clientRecordId` never stands alone. After the grant (or an agent's
delegation) is asked at the client named, the person must be that client's
contact (a live link; for `record.link`, one it held), or the write is
`CONTACT_NOT_OF_THIS_CLIENT` 404 with nothing written: a contact of another
client, of another business, a teammate, the client itself and a made-up id
alike. A person linked to two clients is reached through either, by a caller
whose grants reach that one. An archived client is `CLIENT_ARCHIVED` 409. An
agent reaches all five only under a delegation minted for that client record
(another client's or a task's is `DELEGATION_OUT_OF_PURPOSE`), never on a client
with "no agent edits" on (`CLIENT_NO_AGENT_EDITS` 403, a standing credential
too), and never makes a client.

A client's services (#2646; CS-7.7, R-CRM-4) are records of the `service` type
linked from the client's record:

- `record.create` with `{ operationId, type: 'service', fields: { name } }`
  makes a service, asked of the business (`record:write` business-wide, never
  an agent's). The name is 1 to 120 characters, trimmed, and once per business
  in any letter case (`SERVICE_NAME_TAKEN` 409). It answers `{ recordId, type }`.
  A business without the `agency` preset's service type gets it with its
  first service.
- `record.link` and `record.unlink` with `{ operationId, recordId,
serviceRecordId }`, the client record and the service, add the service to the
  client and remove it (the link is deleted; the service stays). A second add
  or removal answers `linked: false` or `removed: false` and writes nothing.
  A link command names exactly one of `contactRecordId`, `serviceRecordId` and
  `tagRecordId` (`FIELD_VALUE_INVALID`, all three named, otherwise).

The grant (or an agent's delegation) is asked at the client first, as for a
contact; then the service must be a live service record of this business, or
the write is `SERVICE_NOT_FOUND` 404 with nothing written: another business's
service, a person, a client and a made-up id alike. An archived client is
`CLIENT_ARCHIVED`, and an agent meets the same delegation, "no agent edits"
and first-client gate as for contacts. `record.get` of a client answers
`services`, `{ recordId, name }` by name.

`service.list` takes `{}` and answers `{ services }`, the business's live
services as `{ recordId, name }` by name (#2703): the list a client's services
card picks from, this business's alone. A team member whose grants can
reach a client (as `client.list` reaches them: the whole business, or a live
client) reads it; a caller holding none,
or whose grants reach no client, is refused `SCOPE_NOT_GRANTED`, a client
login is refused `NOT_FOUND`, and an agent never reads it.

A client's tags (#2928) are records of the `client_tag` type linked from the
client's record by `tag` links. They are their own list: task tags
(`tag.create`, `tag.list`) are never offered or taken for a client, nor a
client tag for a task.

- `record.create` with `{ operationId, type: 'client_tag', clientRecordId,
fields: { name } }` adds the business's tag of that name to the client,
  making it first when the business has none of that name in any letter case
  only for a person holding business-wide `record:write`. A client-scoped person
  or agent may select an existing name; a new name is `SCOPE_NOT_GRANTED`.
  It is asked at the client, as a contact is, and an agent's under its
  delegation. The name is 1 to 40 characters, trimmed, on one line; anything
  else is `FIELD_VALUE_INVALID` naming `fields`. It answers `{ recordId,
clientRecordId, made, linked }`: the tag's id, whether the tag was made, and
  whether the client did not carry it already. Two adds of one name at once
  leave one tag. A business without the `agency` preset's client tag type
  gets it with its first tag.
- `record.link` and `record.unlink` with `{ operationId, recordId,
tagRecordId }` add a tag the business has to the client and remove it (the
  link is deleted; the tag stays). A second add or removal answers `linked:
false` or `removed: false` and writes nothing.

The grant (or an agent's delegation) is asked at the client first; then a
named tag must be a live client tag of this business, or the write is
`CLIENT_TAG_NOT_FOUND` 404 with nothing written: another business's tag, a
task tag, a service, a person, a client and a made-up id alike. The client's
archive and "no agent edits" switches are read under its lock before anything
is written, so `CLIENT_ARCHIVED` and `CLIENT_NO_AGENT_EDITS` (an agent, by
delegation or standing credential) make no tag. Each change is audited
against the client. `record.get` of a client answers `tags`, `{ recordId,
name }` by name.

`client_tag.list` takes `{}` and answers `{ tags, canManage }`, the business's client
tags as `{ recordId, name, revision }` by name: the list a client's tag box offers as a
teammate types, this business's alone. It is read as `service.list` is: a team
member whose grants can reach a client reads it; a caller holding none is
refused `SCOPE_NOT_GRANTED`, a client login `NOT_FOUND`, and an agent never
reads it.

`canManage` is true only for a person with business-wide `record:write`.
`client_tag.rename` takes `{ operationId, tagRecordId, name, expectedRevision }`;
`client_tag.delete` takes `{ operationId, tagRecordId, expectedRevision }`.
Both require that authority. Rename keeps assignments and rejects another live
tag's name in any letter case. Delete removes all assignments and soft-deletes
the tag. Both compare the list's revision (`VERSION_STALE` on a mismatch) and
return `{ tagRecordId, oldRevision, newRevision, clientRecordIds }` as detail.
The tag and affected clients receive audit events without the name. A link
waiting behind deletion rechecks that the tag is live before it can be added.

### A client's Xero contact (#2643)

`record.set_external_id` takes `{ operationId, recordId, sourceSystem,
sourceId }`: the client record's id (the client's id), `sourceSystem` `xero`,
and the Xero ContactID pasted from Xero, or `null` to clear it. It is the
tracked action `billing mapping changed (client, contact)` under
`billing:manage` asked at that client's party scope, with the money step-up
(C59), asked again at commit; never an agent's, since no agent holds a money
key. It answers `{ recordId, sourceSystem, changed, verified }` and never
echoes an id. The ContactID must be a GUID (8-4-4-4-12 hexadecimal digits;
case and surrounding space are ignored, and it is kept lower-cased); anything
else is `FIELD_VALUE_INVALID` 422 naming `sourceId`, and a system other than
`xero` names `sourceSystem`. It is saved unverified: nothing calls Xero, and
the name check that may verify it comes with the Xero connection (#589). One
ContactID maps to one client of a business: the same one on a second client
is `UNIQUE_VALUE_TAKEN` 409 naming `sourceId`, in words that name neither the
other client nor the id; another business may hold the same ContactID and
neither sees the other's. An archived client is `CLIENT_ARCHIVED` 409; a
client of another business, a task or nothing is `NOT_FOUND`. Sending the id
the client holds, or a clear where none is held, changes nothing. Every
change keeps its old and new id, by whom and when
(`record_external_id_changes`). Classed `client-data`, so the first-client
gate stands in front. `record.get` carries the record's `externalIds`, each
`{ system, sourceId, verified, setAt }`, to an internal team reader (owner,
admin or member) whose grant reaches that client, with any key: no billing
key is needed to see it. No agent reads it, delegated or standing; a client
login, an outside party and a member whose grants reach other clients only
are told `NOT_FOUND` (`tests/records/xero-contact-id-reach.test.ts`).

A client's brand voice answers (#2715, spec #2712) are kept on a record of the
`brand_voice` type linked from the client's record; `record.get` of a client
answers `brandVoiceRecordId`, null before the first answer.

- `questionnaire.answer` takes `{ operationId, clientId, version, questionCode,
value }`: one answer, `{ main, followup, note }`, to one question of the
  release the client is on (a new client's: the current one,
  `voice-2026-10-22-v5`). It is `questionnaire:write`
  asked at that client's party scope: a client person's, on their own client,
  never a teammate's through `record:write` and never an agent's
  (`DELEGATION_EXCLUDES_OPERATION`). The first answer makes the record and its
  link; a second value for a question replaces the first, and each change is
  kept in `record_field_changes`. A resend of one `operationId` answers as the
  first did and writes nothing. It answers `{ clientId, recordId, questionCode,
changed }`, never a value. Not audited, as autosave is; tracked as
  `questionnaire answer saved (question)` and classed `client-data`, so the
  first-client gate stands in front of it.
- An answer that is not valid for its question (an unknown option code, the
  wrong shape), an unknown question code or a version that is not the release
  the client is on is `VOICE_ANSWER_REFUSED` 422, naming the question in `names`, with
  nothing written. An archived client is `CLIENT_ARCHIVED` 409.
- `questionnaire.get` takes `{ clientId }` and answers `{ questionnaire: {
clientId, version, archived, recordId, answers, shows, followups, progress }
}`: the answers held, the question codes that show now and whose follow-up
  shows, and answered of total per section with what is still needed to
  submit. It is `questionnaire:read` asked at that client's party scope: the
  owner, administrators and a teammate where granted, the client person on
  their own client. A client the caller's grants do not reach, another
  business's and an id naming nothing are all `NOT_FOUND` 404. An archived
  client's answers read. An agent reads them on the agent path only, under a
  delegation minted for that client's record carrying `questionnaire:read`,
  while its delegating person holds `questionnaire:read` at that client's party
  scope or business-wide (otherwise `DELEGATION_NARROWED`); another client's or
  a task's delegation is `DELEGATION_OUT_OF_PURPOSE`, and a standing credential
  is `DELEGATION_EXCLUDES_OPERATION`. Both questionnaire forms also require
  the acting agent's [operator-managed provider binding](AGENT-MODEL-BINDINGS.md)
  and the client's current permission for that assessed provider, held through
  the content read. Missing binding or refused client model use returns
  `CLIENT_MODEL_USE_OFF` without questionnaire content. A refused answer names its question and
  never repeats the value sent; text holding a NUL or an unpaired surrogate is
  refused `VOICE_ANSWER_REFUSED` the same way.
- `questionnaire.submit` takes `{ operationId, clientId }` and submits the
  client's answers as they stand (#2716): one submission holding a snapshot of
  the answers, the version and who and when, never changed afterwards. It is
  `questionnaire:write` asked at that client's party scope, as an answer is,
  and never an agent's (`DELEGATION_EXCLUDES_OPERATION`). Below 80 percent of
  the questions answered it is `VOICE_NOT_READY` 409, its fix naming how many
  more answers are needed, with nothing written. Submitting does not lock the
  answers: a later answer leaves every snapshot as it was, and submitting
  again adds a submission. A resend of one `operationId` answers as the first
  did and adds nothing. It answers `{ clientId, submissionId, version }`,
  never an answer. Audited, tracked as `form submitted (brand voice,
version)` and classed `client-data`, so the first-client gate stands in
  front of it; an archived client is `CLIENT_ARCHIVED` 409, and a client the
  caller's grants do not reach is answered as an id naming nothing.
- `questionnaire.get` also answers `submissions`, newest first: `{
submissionId, version, submittedBy, submittedAt }` per submit, the actor who
  submitted and the instant. Each carries the snapshot as `answers` only when
  the body sends `snapshots: true`. A submission copied from the voice app
  says so: `copiedFrom: "voice_app"` with `copiedAt`, the instant it was
  copied, and `submittedAt` the voice app's own time; any other has both null.
- `questionnaire.get` with `history: true` also answers `history`: for each
  held answer, by question code, its earlier values newest first, each `{
from, to, by, byKind, at }` (the person's name, or null for an agent or the
  system), at most ten, from the record's field change history and only up to
  the revision the answers were read at. The client record's Brand voice
  section reads it. A client's own login, reading outside the team, gets `by`
  only on its own changes and null on the team's. A flag that is not true or
  false is `FIELD_VALUE_INVALID` 422 naming `history`. The agent path never carries
  history.
- `questionnaire.upgrade` takes `{ operationId, clientId, toVersion }` and
  moves the client's answers to a later questionnaire release. Every released
  definition is kept and one is current per form
  (`packages/core-records/src/voice/releases.ts`); a new client's first answer
  starts on the current release, and a client with answers answers the release
  they are on until they are moved. Each answer whose question is unchanged
  (same source id, prompt, kind and option labels) is carried, its option codes
  translated through the release's mapping; a changed question starts
  unanswered. The answers go on a new brand voice record of the later release,
  linked to the client; the earlier record keeps its answers and their history
  and reads only (an answer naming the earlier release is `VOICE_ANSWER_REFUSED`
  422), and submissions are untouched. It is `questionnaire:manage` asked at
  that client's party scope: the owner's and administrators', or a teammate's
  granted it; never a client login's (`SCOPE_NOT_GRANTED` 403) and never an
  agent's (`DELEGATION_EXCLUDES_OPERATION`). A release that is not released is
  `VOICE_VERSION_UNKNOWN` 422; the release the client is on, an earlier one,
  one no mapping leads to from theirs, and a client with no answers yet are
  `VOICE_UPGRADE_REFUSED` 409, each naming the versions, with nothing written.
  A resend of one `operationId` answers as the first did and writes nothing.
  It answers `{ clientId, recordId, fromVersion, toVersion, carried,
notCarried }`, the counts of answers moved and left behind, never an answer.
  Audited, tracked as `questionnaire upgraded (from, to)` and classed
  `client-data`, so the first-client gate stands in front of it; an archived
  client is `CLIENT_ARCHIVED` 409, and a client the caller's grants do not reach
  is answered as an id naming nothing. How a release is cut is in
  [questionnaire releases](questionnaire-releases.md).
- `questionnaire.get` also answers `earlier`, latest first: `{ version,
recordId, answers }` for each release the client's answers were moved on from,
  as they stood when moved.
- `questionnaire.get` also answers `unmapped`: the copied voice app answers
  with no question here, read only, empty for none.

### The voice app's export

`questionnaire.import` copies the voice app's answers onto Ops Astro clients,
one voice space at a time. The command line reads the voice app's operator
export and sends each space as one call:

```sh
ops-astro questionnaire.import --file <export.json>            # a dry run
ops-astro questionnaire.import --file <export.json> --apply    # the copy
```

The file is opened read only and never written, and nothing here reads or
writes the voice app's database or storage: every voice answer stays there,
untouched, until Nathan says otherwise. The export is one JSON object:

```json
{
  "format": "ops-astro-voice-export-1",
  "exportedAt": "2026-12-01T00:00:00.000Z",
  "spaces": [
    {
      "clientId": "<the Ops Astro client's id>",
      "spaceCode": "<the voice space's code>",
      "version": "voice-2026-08-14-v4",
      "answers": { "<v5 question code>": { "main": "", "followup": "", "note": "" } },
      "unmapped": [{ "code": "<old code>", "question": "<its text>", "answer": "<the answer>" }],
      "submittedAt": "2026-10-30T03:04:05.000Z",
      "referenceCount": 2
    }
  ]
}
```

- `version` is the voice questionnaire the space was answered on; `answers`
  are already keyed by v5 question code, mapped by the voice app's own upgrade
  mapping. Answers with no v5 question go in `unmapped` with their old code,
  question and answer as text (at most 500). `submittedAt` is the space's
  latest submission in the voice app, or null for none. `referenceCount` is
  the space's reference file count, kept as a cross-check for the file copy.
- Each call takes one space plus `operationId` and `apply`, and runs in its own
  transaction. Without `apply: true` it is a dry run: every check below runs
  and no client data is written; like every call it adds its one audit event
  and its operation record, which name no answer. With it, the client's brand voice record is made,
  the answers are written (each change kept in `record_field_changes`), the
  unmapped answers are kept read only on the record (`voice_app_unmapped`,
  owned by this command alone), and, when `submittedAt` is set, one submission
  is written at that time marked `copiedFrom: "voice_app"`.
- It is `questionnaire:manage` asked business-wide: the owner's and
  administrators', never a teammate's without it, a client person's or an
  agent's (`DELEGATION_EXCLUDES_OPERATION`). Classed `client-data`, so the
  first-client gate stands in front of it, a dry run included.
- A client of another business and an id naming nothing are `NOT_FOUND` 404,
  alike; an archived client is `CLIENT_ARCHIVED` 409. A client that already
  has brand voice answers is refused 409, so a copy never overwrites and a
  second run copies nothing: `VOICE_ALREADY_COPIED` when an earlier
  `questionnaire.import` copied them (any field of the client's records changed
  under one of its operations that copied brand voice answers, by the same
  actor), even if they were changed
  or moved to a later release since, and `VOICE_ALREADY_ANSWERED` when they
  were given here. An answer
  its question cannot take is `VOICE_ANSWER_REFUSED` 422 naming the question,
  and nothing is written for that space; an answer keyed by a code that names
  no question is the same refusal naming `answers`, never the code. A malformed
  field is
  `FIELD_VALUE_INVALID` 422 naming it. No refusal repeats a value sent.
- It answers `{ clientId, spaceCode, version, applied, answers, unmapped,
submission, referenceCount }`: counts, never an answer.
- The command line sends only the space's fields named above, so no other
  field of the file reaches the server or its audit. It prints one receipt:
  `{ applied, copied, skipped, copiedEarlier, totals }`,
  each copied space with its counts, each skipped one with the refusal's
  code, `names` and fixes, and in `copiedEarlier` the client id and space code
  of each space an earlier run already copied (`VOICE_ALREADY_COPIED`), which is not
  skipped. So a file sent again after an answer was lost on the way back
  (`NO_ANSWER` or `HTTP_<status>` on the first run) lists that space as copied
  earlier. It exits 0 when no space was skipped, 1 when any was refused,
  3 when the server did not answer and 4 on a fault; a file it cannot read is
  2, named by its fault alone. Running it on production is a switch-on step on
  Nathan's go, after the first-client gate.

#### The space's other sections: website, Scaling Roadmap and consent receipts

A space may also carry the client's standalone Scaling Roadmap answers and the
consent receipts the client's voice account recorded:

```json
{
  "clientId": "<the Ops Astro client's id>",
  "spaceCode": "<the voice space's code>",
  "answers": {},
  "roadmap": {
    "version": "roadmap-2026-10-13-v1",
    "answers": { "roadmap-attract-search": { "main": "Yes", "followup": "", "note": "" } }
  },
  "consents": [
    {
      "revision": 3,
      "noticeVersion": "voice-consent-2026-10-11-v1",
      "termsAgreed": true,
      "privacyAcknowledged": true,
      "allowExternalAi": false,
      "acceptedAt": "2026-10-11T04:05:06.000Z",
      "recordedAt": "2026-10-12T04:05:06.000Z",
      "privacyVersion": "<the privacy notice's version>",
      "privacySourceUrl": "<its address>",
      "privacySourceSha256": "<64 hex>",
      "termsSourceUrl": "<the terms' address>",
      "termsPolicyId": "<the terms' policy id>",
      "termsSnapshotSha256": "<64 hex>"
    }
  ]
}
```

- `roadmap.answers` are keyed by question source id, which the standalone
  roadmap and the brand voice questionnaire's Scaling Roadmap section share
  (`roadmap-attract-search` and its 23 siblings). `consents` are the voice
  app's `voice_consent_events` rows for the client's voice account, at most
  100, each once by `revision`, the voice account's own id left out. A space
  with no brand voice answers sends `answers: {}` or leaves `answers` and
  `unmapped` out.
- The command line sends a space's sections as a second `questionnaire.import`
  for the same client, `{ operationId, clientId, spaceCode, roadmap?,
consents?, apply? }`, in its own transaction, after the brand voice answers:
  only when those were copied, copied earlier, already given in Ops Astro
  (`VOICE_ALREADY_ANSWERED`), or the space has none. Otherwise the sections
  are skipped as `BRAND_VOICE_NOT_COPIED`, so a roadmap answer never makes the
  brand voice record that a refused copy still has to make. A call carrying
  `roadmap` or `consents` with any of `answers`, `unmapped`, `version`,
  `submittedAt` or `referenceCount` is `FIELD_VALUE_INVALID` naming that
  field.
- A dry run writes no brand voice answers, so after a space's answers would
  copy, its sections call also sends `brandVoiceCodes`: the codes of the
  questions those answers fill (any with text). The server counts those
  questions as answered, so a roadmap answer to a question the space's brand
  voice answers also fill is counted kept, as the apply counts it. On an apply,
  or when it is not a list of at most 500 question codes, `brandVoiceCodes` is
  `FIELD_VALUE_INVALID` naming it.
- A roadmap copied onto a client before any brand voice answers makes the
  client's brand voice record, so a later brand voice copy for that client is
  refused as `VOICE_ALREADY_ANSWERED`, never as `VOICE_ALREADY_COPIED`, which
  only a copy of brand voice answers earns.
- Under the client row's lock, a roadmap answer is written only where the
  client has no answer to that question; one the client has is kept and
  counted, never overwritten, so a second run copies nothing. Each is checked
  as the client's own answer is: one it cannot take is `VOICE_ANSWER_REFUSED`
  naming the question, and a source id naming no Scaling Roadmap question is
  the same refusal naming `roadmap`, never the id. Either refuses the whole
  call, receipts included. The written answers' changes are kept as any copy's.
- A receipt that is wrong refuses the whole call as `FIELD_VALUE_INVALID`
  naming its field, as `consents.acceptedAt`, and the fix says which receipt,
  by its `revision`, and what the field must be. A receipt whose `revision` is
  itself wrong goes by its place in the list, from 1. A field the format does
  not name, a receipt that is no object and a list that is no list or is too
  long name `consents` alone. Apart from the revision, no value sent is
  repeated, nor the name of a field the format does not have. The first fault
  is named, in a dry run and an apply alike.
- A receipt is copied once per client and `revision`
  (`client_voice_consents`), read only. It is history: copying a receipt
  whose `allowExternalAi` is true never switches the client's model use on;
  the client marks that again, or a teammate sets it on the client's written
  request.
- The call answers `{ clientId, spaceCode, applied, roadmap: { copied, kept },
consents: { copied, already } }`: counts, never an answer or a receipt's
  text. Refusals, authority and the gate are the brand voice call's, above.
- `questionnaire.get` adds `consentHistory`: the copied receipts, latest
  revision first, each with `copiedFrom: "voice_app"` and `copiedAt`.
- The receipt adds `sections: { copied, skipped, totals }`: per client the
  roadmap answers copied and kept and the receipts copied and already held,
  so a second run says per client why nothing was copied; `totals` holds
  `spaces`, `roadmapCopied`, `roadmapKept`, `consentsCopied`,
  `consentsAlready` and `skipped`. A skipped sections call counts toward the
  exit as a skipped space does.

#### Website answers in the same sections call

A space may also carry `website`. The CLI sends it with the space's other
sections, after its brand voice answers and under the same continuation rule.
A refused brand voice copy leaves the website section waiting with
`BRAND_VOICE_NOT_COPIED`. The export format remains `ops-astro-voice-export-1`.

```json
{
  "website": {
    "version": "website-2026-11-30-v1",
    "answers": { "q_website_code": { "main": "Draft answer", "followup": "", "note": "" } },
    "submission": {
      "submittedAt": "2026-12-01T03:04:05.000Z",
      "answers": { "q_website_code": { "main": "Submitted answer", "followup": "", "note": "" } }
    }
  }
}
```

Replace `q_website_code` with a question code from that released website
form. `submission` is null when the source was never submitted. Its answer
snapshot is separate from the current draft, so later edits do not rewrite
what the client submitted. Either map may be empty, but both cannot be empty.
Unknown keys, unrecognised versions, malformed answers and future or invalid
submission dates are refused by field name. Every answer is checked against
its complete map, independent of key order. These checks apply before any
section writes, so a refused website section takes back the whole sections
call. The copied snapshot need not meet today's submit readiness; a client's
later normal submission still must.

The client row stays locked through the copy. An existing website record is
left untouched, even if the client cleared its answers. The counts-only
applied detail adds `website: { answers, submission, reason }`, where `answers`
is the number of draft answers copied and `submission` says whether the latest
snapshot copied. `reason` is `copied`, `already_copied` or `already_answered`.
An existing website does not stop fresh roadmap answers or consent receipts.
A second apply copies nothing from the website and explains why, including a
source with an empty draft and only a submitted snapshot.

The CLI adds the same website detail per client and `websiteAnswers` and
`websiteSubmissions` to its section totals when the file carries website data.
A dry run gives the same planned counts and writes no client data. Every
applied copy leaves the source file unchanged. Running this on production
remains a separate operator switch-on step after the first-client gate.

`questionnaire.get` with `form: "website_onboarding"` and `snapshots: true`
reads the copied draft and the separate snapshot through the existing client
permission. Its submission has `copiedFrom: "voice_app"`, `copiedAt` and the
original `submittedAt`; a normal submission has null copy provenance. Website
and brand voice submission lists remain separate. There is no new export
command or permission.

### A client's login (C39-C)

A teammate gives one contact of a client a login to that client's
questionnaire. Each act is `access:share` asked at that client's party scope,
a person's and never an agent's (`DELEGATION_EXCLUDES_OPERATION`); a caller
without the key there is `SCOPE_NOT_GRANTED` 403 whatever id it sends. A
client has at most one live login or invitation, so each act names the client.

- `client_login.invite` takes `{ operationId, clientId, contactRecordId }`:
  an invitation to the address on that contact's card, bound to the client and
  that address, for 7 days, mailed through the invitation send. It answers `{
invitationId, clientId, state: 'pending' }`. Refused: a client of another
  business or none, or a person who is not a live contact of it (a teammate, a
  person who has held a login), `NOT_FOUND` 404; a card with no address
  `FIELD_VALUE_INVALID` 422; an archived client `CLIENT_ARCHIVED` 409; a client
  with a live login or invitation `CLIENT_LOGIN_TAKEN` 409; an address with any
  login or pending invitation, in this business or another,
  `LOGIN_HELD_ELSEWHERE` 409 (another business's hold counts against the
  asker's hourly limit, as for `invitation.create`); a card changed meanwhile
  `TRANSITION_NOT_PERMITTED` 409. Classed `invitation`: the first-client gate
  stands in front of it.
- `client_login.resend` takes `{ operationId, clientId }`: the pending
  invitation's 7 days start again and a new link is mailed; the older one
  dies. Classed `invitation`. A client of another business or none is
  `NOT_FOUND` 404; nothing pending is `TRANSITION_NOT_PERMITTED`.
- `client_login.revoke` takes `{ operationId, clientId }`: a pending
  invitation is revoked and its link dies; an accepted one's login ends as
  `access.end` ends a person's access (a login the provider refused as taken
  is ended too, so its person is a contact again), answering `{ invitationId, clientId,
state: 'ended', endingIds, grantsRevoked }`; the person's next request is
  `AUTH_ACCESS_ENDED`. Never held by the gate; an archived client's login can be
  ended.
- `client_login.get` takes `{ clientId }` and answers `{ login: { clientId,
state, personId, name, expiresAt } }`, `state` one of `none`, `pending` (with
  when it lapses) or `active`; never an address or a link. A person with a
  live login is not in the client's contacts list, so this names them; once
  their login is revoked they are listed again, and can be invited again
  under an address no login holds. The revoked login's own address is let go
  by the endings loop once its ending has settled (the provider's user kept,
  banned, at a reserved address), and can then be invited again. Until then
  `login.ending` lists that contact, `{ personId, sameAddress }`, with whether
  their card still has that address; it is left out when there is none.
- The link is accepted on the enrolment page (`POST /api/enrol`), which
  answers `{ accepted: true, for: 'client' }` for a client's invitation. The
  team's `invitation.resend` and `invitation.revoke` answer `NOT_FOUND` for a
  client's invitation, and `invitation.list` does not list one.

A client's website onboarding answers are kept the same way, on a record of the
`website_onboarding` type linked from the client's record, beside the brand
voice one (`packages/core-records/src/voice/website-store.ts`).

- `questionnaire.answer`, `questionnaire.submit` and `questionnaire.get` take
  `form`: `brand_voice` (the default, sent or left out) or `website_onboarding`.
  Any other is `FIELD_VALUE_INVALID` 422 naming `form`. The same key at the
  same party scope, the same agent rules, gate class, archive refusal and replay
  hold for both forms; a website answer's or submit's applied detail also names
  `form`, and a website answer's names the `version` it was given on. A website
  submit is tracked as `form submitted (website onboarding, version)`: its
  applied audit event names the website record, and its actor and operation
  lead to the submission row holding `form` and `version`. The website release is `website-2026-11-30-v1`, the
  website form's current release in the registry; an answer naming another
  release, or a brand voice question code, is `VOICE_ANSWER_REFUSED` 422.
- A website submit needs every shown required question met: a link question by
  a valid link on its hosts, or by an answer to its fallback question. Short of
  that it is `VOICE_NOT_READY` 409, its fix naming how many required questions
  are still unmet, with nothing written. A submission is a row of
  `questionnaire_submissions` with `form` `website_onboarding`; each form's
  `questionnaire.get` lists its own submissions only.
- `questionnaire.get` with `form: website_onboarding` answers `{ questionnaire:
{ clientId, form, version, archived, recordId, answers, shows, followups,
progress, submissions, offers } }`, `history` with `history: true`, naming a
  client's own login's changes only, as for brand voice. `shows`
  holds a fallback question only while its link question shows and holds no
  valid link; `progress` counts the shown questions and adds `missingLinks`,
  the required link questions still unmet. `offers` are the prefill offers ("Use
  this"), by question code: `{ code, value, text, from }`, worked out from that
  client's own brand voice answers and earlier website answers only, never into
  a question that holds an answer or was answered in the latest website
  submission, and none for an archived client. `value` is `null` when nothing
  can be filled: an address that will not split is only shown as written in
  `text`, never filled. Reading writes nothing;
  accepting an offer is an ordinary `questionnaire.answer` of its `value`. The
  account's sign-in email is not offered.

### Ending a person's access (C58)

`access.end` takes `{ operationId, holderId }` under `access:manage`, never an
agent's: the tracked action `access ended (person: login, sessions, grants)`,
audited. In one transaction, under the access lock, the person's membership
and acting identity end, every live grant they hold and every delegation they
gave are revoked with one authority-loss classification, every agent
credential they issued in this business and not yet revoked is revoked by the
caller with its agent actor, and one access ending is written per login
mapped to them. It answers `{ personId, grantsRevoked, delegationsRevoked,
credentialsRevoked, classifiedHolds, endingIds }`. A person with no active
membership in this business, another business's included, is `NOT_FOUND` 404
naming `holderId`; a malformed id is `FIELD_VALUE_INVALID` 422. Ending the last
business-wide `access:manage` of a person who can sign in is
`ACCESS_LAST_MANAGER` 409.

From the commit the person's next call is `AUTH_ACCESS_ENDED` 403 (a login
this business ended, whatever its person is given later; a login it never knew
stays `AUTH_NO_MEMBERSHIP`), whatever the sign-in provider has done. Each ending owes the provider two steps, never
taken inside the act's transaction: end every session of the login, then deactivate
the login. Both are a 100-year ban through GoTrue's admin API
(`PUT /admin/users/<id>`), each done once the ban holds: GoTrue has no admin
call that ends a user's sessions, and it refuses a banned user's every refresh
and sign-in, so the ban is the session end (ORCH46). What access token is left
runs out within the hour and is refused here from the commit. GoTrue keeps a
banned user's sessions and refresh tokens, so an unban would revive them:
restoring access is a new login, never an unban (ORCH46). A provider user is
one person's across every business, while a login is one business's: while the
subject still has a live login in another business (mapped, its access not
ended there), both steps are stamped done with the reason `shared` and nothing
is sent, so ending access here never ends it there; the business that ends it
last bans (`loginLiveElsewhere`, on the owner's connection, answers yes or no).
The check is asked again under the login's subject lock
(`second-factor-subject:<digest>`, `lockLoginFactors`), through
`public.factor_login_live_elsewhere`, and the lock is held until the steps are
stamped, so a login another business maps under that lock is either seen or
mapped after the stamp. The wait for that lock is bounded
(`ACCESS_ENDING_LOCK_WAIT_MS`, 5 seconds, as `lock_timeout`): an ending that
cannot take it in time is left unstamped and owed for the next pass, and
counted as a fault, so `--once` exits 1. Under the lock the ending's stamps are read again with its row locked,
so a step another retry stamped while this one waited is never asked again. The calls carry the
admin key, `SUPABASE_SERVICE_KEY` (loopback tests only; hosted jobs use the
[auth-admin Edge Function](AUTH-ADMIN.md); with none
set on a local stack, a five-minute `service_role` bearer signed with the local
auth key, minted per call); with neither, nothing is sent and both steps stay
owed. Sign-in never reads the key (`apps/api/server.ts`, `providerAdminKey`,
`goTrueLogins`). Every answer is shaped as C59's are
(`apps/api/auth/logins.ts`): one destination, no redirect, a time limit the
answer cannot stretch, a size limit, a shape per call; anything else is a fault
by its kind and the step stays owed. Where the server holds the provider key (the local server), the route tries
the act's own endings as soon as it commits. Hosted, the Vercel function holds
neither the key nor the owner login, and the endings loop (`pnpm endings`,
`apps/endings`, on the environment's machine beside the forwarder) asks for
every owed step each `ACCESS_ENDING_RETRY_SECONDS` (60). Hosted, it reads the
businesses' ids on the lookup login and each one's owed jobs on the application
login, under its tenancy, and hands each job to the Edge Function
(`retryHostedJobs`); on a loopback issuer it reads business ids and the shared
check on the owner login only, and settles business by business on the
application login (`retryAccessEndings`). Each pass prints its backlog, every
ending and reset still owed, one another retry holds included, and hosted how
many businesses it asked. `pnpm endings --once` runs one
pass and exits 1 if it could not finish or a step ended on a fault, so
a scheduler sees the backlog. It refuses to start without `DATABASE_URL`,
`GOTRUE_URL` (https or loopback) and, hosted, `DATABASE_LOOKUP_URL` and
`AUTH_ADMIN_SECRET`; on a loopback, `DATABASE_ADMIN_URL`. Hosted, it refuses the
owner's login, by the setting's name and by what the database says each login
is ([AUTH-ADMIN.md](AUTH-ADMIN.md)). It refuses a database setting postgres.js would not
read as written (a host list, or a raw comma or second `@` before the host),
naming the setting and never its value. Each owed ending is claimed for 30
seconds just before its own calls, so two retries never call the provider at
once for one ending and a slow pass never lets a later row's claim lapse; a
step done is stamped once and never asked again (`settleAccessEndings`,
`commands/access-end.ts`).

### Resetting a member's authenticator (C59)

`access.reset_factor` takes `{ operationId, holderId }` under `settings:manage`,
never an agent's: the tracked action `second factor reset (person, by)`,
audited against the caller with the member as its subject. It asks the
caller's own step-up, a sign-in with the second factor inside the last 60
minutes, whatever `money_step_up_required` holds (`STEP_UP_REQUIRED` 403). A
malformed id is `FIELD_VALUE_INVALID` 422; a holder with no active membership
in this business, another business's included, is `NOT_FOUND` 404 naming
`holderId`; a member with no verified factor here is `FACTOR_NOT_ENROLLED` 409.
The caller's own person, a member holding a business-wide grant the caller
does not hold (no reset upward: an owner may reset another owner, a peer an
equal-grant peer, never a lesser `settings:manage` holder the owner,
ORCH66-FACTORM2), a member whose sign-in login is not exactly one, and a login
still live in another business (mapped there, its access not ended) are
`FACTOR_RESET_REFUSED` 409, in one set of words for every reason, which never
say where else the login is; nothing is written or sent.

In one transaction, under the access lock, the member's live factor is
recorded removed (here and by subject, 0064), every session of theirs is ended
(0057, 0063), and one reset row owes the provider GoTrue's admin removal of
that factor (`DELETE /admin/users/<subject>/factors/<factor id>`, 20261004091551). It
answers `{ resetId, providerStep }`: `owed` from the act, `done` when the local
server, holding the admin key, sent the removal as soon as the act committed.
Hosted, the endings loop sends it each `ACCESS_ENDING_RETRY_SECONDS`
(`retryOwedSteps`, beside the access endings). Each owed row is claimed for 30
seconds just before its own call, so two settles never call at once for one
reset and a slow pass never lets a later row's claim lapse; done is stamped
once and never asked again, and an answer that comes back after the row is
done stamps nothing. Done is the factor named back by its id, or GoTrue's 404
with `error_code` `mfa_factor_not_found` (the factor already gone, an earlier
answer lost); anything else, any other 404 included, is a fault by its kind
alone, with the step left owed (`settleFactorResets`,
`commands/factor-reset-settle.ts`). The live-elsewhere check runs inside the
command's transaction through `public.factor_login_live_elsewhere(login)`, a
security definer that takes a login id of the transaction's own business,
never a subject, reads the subject itself and answers one boolean: true with
no business set or an id that is not a login here. PUBLIC may not execute it;
the application role may. Any path that ever maps a login into a business must
first take the `second-factor-subject` lock the reset holds, so the check
holds to the commit.

### The overseas-services register (C81, SP-25)

`privacy.set_overseas_service` takes `{ operationId, service, receives, where,
trainsOnIt, contract, toConfirm, inUse }`, every field each time, under
`privacy:manage` and never an agent's. It sets the row of that service (its
name matched in any letter case) and answers `{ serviceId }`; each change is
its own audited operation. `service` is 1 to 120 characters, `receives` 1 to
2,000, the other three 1 to 1,000; `toConfirm` and `inUse` are booleans. A bad
field is `FIELD_VALUE_INVALID` 422 naming the field alone. A service no longer
used is set `inUse: false` and kept.

A privacy-policy draft takes the register's rows in use and their digest with
it. Approving or publishing that version is `LEGAL_REGISTER_CHANGED` 409 once
the register has changed since the draft (draft again), and
`LEGAL_REGISTER_UNCONFIRMED` 409 while any of its rows is `toConfirm`. The
other documents do not read the register.

### The data-class register (C81)

`privacy.set_data_class` takes `{ operationId, dataClass, purpose,
disclosures, retention, deletion, inUse }`, every field each time, under
`privacy:manage` and never an agent's. It sets the row of that class of
personal information (its name matched in any letter case) and answers
`{ dataClassId }`; each change is its own audited operation. `dataClass` is 1
to 120 characters and the other four 1 to 2,000 each, all required, so a class
missing its purpose, disclosures, retention or deletion is refused; `inUse` is
a boolean. A bad field is `FIELD_VALUE_INVALID` 422 naming the field alone. A
class no longer held is set `inUse: false` and kept.

A privacy-policy draft takes the classes in use and their digest with it.
Approving or publishing that version is `LEGAL_DATA_CLASSES_CHANGED` 409 once
the classes have changed since the draft (draft again). The other documents do
not read the classes. C62's retention table and the privacy-request workflows
read the same rows through the records package (`readDataClasses`).

## Agent credentials (API-2)

An API-2 bearer receives `CLIENT_MODEL_USE_OFF` (403) for `client.list`,
`record.get`, `docs.tree` and `docs.page`. Each returns the same empty `names`
and explanation that the credential has no trusted model provider. No client
or page is looked up, even when its AI permission is on. Other credential
operations and task-delegated reads keep their existing behaviour.

Two tracked actions on the person prefix only, each under `credential:write`
and never an agent's (an agent is refused `DELEGATION_EXCLUDES_OPERATION`):

- `credential.issue` (`agent credential issued`) takes
  `{ operationId, scope, expiresAt, purpose }` and issues a credential of the
  caller's own. `scope` is 1 to 32 distinct `{ collection, action }` keys, each
  held by the caller at business scope (otherwise `CREDENTIAL_SCOPE_WIDENS` 403) and never `decide`, `share` or `manage`, nor `account:write`, `chat:comment`, `conversation:read`, `credential:write` or `operations:read`, which the key catalogue says no agent may hold (`CREDENTIAL_ACTION_EXCLUDED`
  403). It never holds a money key (C59's set, `billing:read` included): an
  agent may hold none (`docs/design-system/CAPABILITY-SLICES.md`), so a scope
  with one is `CREDENTIAL_MONEY_KEY_EXCLUDED` 403 on any sign-in. `expiresAt` is an ISO 8601 UTC time after now and at most 90 days of 24 hours from the database issue timestamp.
  `purpose` is 1 to 200 characters. Its detail is
  `{ credentialId, agentActorId, scope, expiresAt, credential }`.
  `credential` is the secret, in this answer only; the register keeps it null.
  The same operation replayed by the issuer answers the same secret while the
  credential is live, and `credential: null` once it is revoked or expired; a
  live one holding a forbidden key is `CREDENTIAL_ACTION_EXCLUDED` 403, or
  `CREDENTIAL_MONEY_KEY_EXCLUDED` 403 for a money key. Replay asks every stored
  key against the issuer's current business-wide grants after its audit wait;
  a lost key is `CREDENTIAL_SCOPE_WIDENS` 403, with no secret returned.
  Issuance also checks its own grant, ticked keys and expiry after that wait.
- `credential.revoke` (`agent credential revoked`) takes
  `{ operationId, credentialId }`. The issuer revokes their own; anyone else
  needs `access:manage` too. A credential of another business, a made-up one,
  and another person's without `access:manage` are all `NOT_FOUND` 404; a
  second revocation is `CREDENTIAL_ALREADY_REVOKED` 409. Its detail is
  `{ credentialId }`.

A bad field is `FIELD_VALUE_INVALID` 422 naming the field alone; no refusal,
detail or audit event carries the purpose or the secret. Using a credential on
the agent route waits on S0-6's bearer scheme.

## The first-client gate (S0-5)

An installation is made-up or real (`ops.installation`, migration 0058).
Every command the catalogue classes `client-data` or `invitation` reads
`public.first_client_readiness()` inside its own transaction, after
authority and before the handler, on the person and agent routes. On a
real-data installation with any gate item open it is refused `GATE_SHUT` 409,
naming the open items, and writes nothing. A made-up-data installation, the
test harness and staging included, runs them. An installation with no mode
row refuses them too, naming `installation`, and one whose readiness function
is gone fails them. Only a database from before 0058, with neither the
function nor `ops.installation`, runs them, as 0058 provisions it made-up.

A replay of a stored success asks the gate too, for the same commands (#2691):
on the person route after the door's preparation, where a fresh attempt asks
it (`withheldNow`, `commands/envelope.ts`), and on the agent route before any
row is served again (`replaying`, `commands/agent-replay.ts`). A write applied
while the gate was open and sent again under the same `operationId` once it
shuts is refused `GATE_SHUT` 409 and writes nothing. The audit row is
`refused`, as a fresh refused attempt's is, and the register row keeps the
success, so the same resend answers it again once the gate opens. A stored
refusal replays as stored, and the shared `enter` holds no gate of its own.
`tests/records/client-record-replay-gate.test.ts` holds it.

`task.share_with_client` is `client-data` (MP-4-10): a share gives the task to
the client's existing people and enrols or invites no one, so it is shut while
an item is open and is never an `invitation`. `task.revoke_client_share`
gives no one anything and is not gated.

The eight items are `ops.gate_items` rows, each with an `https` evidence link:
`tested-backups`, `second-factor`, `legal-basics`, `privacy-act-statement`,
`overseas-register`, `breach-runbook`, `security-pass`, `phone-alerts`. Two
closing lines are rows too (migration 0060), each with the owner's one line
(`statement`, at most 500 characters, no line breaks) as well as its link, and
open until recorded like any item: `cloudflare-rolled` (the link shows the old
credential refused; the line records the new one in custody) and `training-line` (item 5's dated line that
model training is off on both model accounts, carrying a real `YYYY-MM-DD`
date, with its evidence link). The eight items carry no line. 0060's third
closing line, `privacy-opt-in` (an entry on the OAIC's Privacy Opt-In
Register), is gone (#2713, migration 20261208190000): the owner is not
required to opt in, so the gate does not ask for it, and recording it is
refused naming `item`. A row an installation had recorded for it is kept in
`ops.gate_items_retired`, which the application cannot read. Item 3's tested
manual privacy-request procedure has a line of its own (migration 0071),
`privacy-procedure`: the procedure's dry run ([PRIVACY-RUNBOOK.md](PRIVACY-RUNBOOK.md)),
recorded with its `https` link and no owner's line, and open until recorded,
so item 3 done does not close it. The table holds the same rules. The mode
moves from made-up to real only while every item and line is done, and never
back; the row cannot be deleted.

Two commands move the gate (migration 0059), and a third records the capture
pool's reviews beside it (#2018), each a person's under
`operations:manage` in the business that operates the installation
(`ops.installation.operator_business_id`, set at provisioning), never an
agent's or a delegation's; any other caller, and every caller while no business
operates it, is refused `SCOPE_NOT_GRANTED` 403 and writes nothing:

- `operations.record_gate_item` takes `{ operationId, item, evidence,
statement? }`: one of the eight items, two closing lines or the procedure
  line, one `https` link of at most 2000 characters with no spaces, and the
  owner's line on a closing line only, each refused `FIELD_VALUE_INVALID` 422 naming the field.
  Items 3 to 6 take only the link to their document's version published in the
  operator's business, pinned to its version and digest (C81): `legal-basics`
  and `overseas-register` the privacy policy's, `privacy-act-statement` the
  data-handling statement's, each `https://<host>/legal/<businessKey>/<document>/?version=<v>&digest=<sha256>`,
  and `breach-runbook` the runbook's, `https://<host>/settings/operations/?runbook=<v>&digest=<sha256>`,
  where the runbook fits on one page (1,000 words). A link with a user name,
  password, port other than 443 or fragment is refused; the host is not
  checked, since commands are not told the served host. Any other link, or none
  published, is refused `FIELD_VALUE_INVALID` 422 naming `evidence`.
  `tested-backups` takes only the operations page, `https://<host>/settings/operations/`,
  with no query and the same link rules, while `ops.last_tested_restore` holds a
  passed drill inside the restore window, else `evidence` is refused;
  `second-factor` is refused naming `item` unless the login recording it has a
  factor of its own, verified through any business and not since removed;
  another login of the same person does not count. Both are read after the installation's row lock. An item is
  recorded once; a second record is refused `GATE_ITEM_ALREADY_RECORDED` 409
  and the first evidence stays.
- `operations.change_installation_mode` takes `{ operationId, mode: 'real' }`.
  While any item is open it is refused `INSTALLATION_NOT_READY` 409 naming
  them; `mode: 'made-up'` is refused `INSTALLATION_MODE_ONE_WAY` 409; an
  installation already real is refused `TRANSITION_NOT_PERMITTED` 409 naming
  `mode=real`, writes nothing and audits only the refusal.
- `operations.record_capture_pool_review` (C35, #2018) takes `{ operationId,
review, poolVersion, evidence, company }`: one closed other-company
  adversarial review of the capture pool. `review` is its identity, lower-case
  letters, digits, `.`, `_` or `-`, at most 64, with no spaces; `poolVersion`
  is the pool the fence runs now (`CAPTURE_POOL_VERSION`); `evidence` one
  `https` link of at most 2000 characters with no spaces, sign-in details, port
  or fragment; `company` the reviewer's company, at most 200 characters with no
  surrounding spaces. Each is refused `FIELD_VALUE_INVALID` 422 naming the
  field. A review is recorded once, with the recording person, actor and
  operation; a second record is refused `POOL_REVIEW_ALREADY_RECORDED` 409 and
  the first evidence stays. The site runner reads the recorded identities into
  its fence (docs/local/SITE-RUNNER.md, "Review captures").

The application's role reads both tables; it may insert a gate item and update
the mode alone, and nothing else, and it writes them only through these two
commands.

## A task's client is locked once it has content (S0-5)

`task.set_party` changes a task's client only while the task is empty: its
history (applied audit events about it) holds nothing beyond its creation and
earlier client changes, and no row names it (a subtask naming it as its parent, a
proposal, a planned run, an envelope, a lease, an alert, or a time entry,
deleted or not). Otherwise it is
refused `CLIENT_LOCKED` 409 and writes nothing, on the API and the command
line alike. The check runs under the task's row lock, so a content write
holding that lock lands wholly before it (the change is refused) or wholly
after it (the write is stale against the change's revision and retried). A
trashed task still answers `NOT_FOUND`.

## Workflow triggers (C33)

Settings ▸ Workflow triggers: one read on `settings:read`, and two changes,
each held business-wide and never an agent's. `activation.change` is
`settings:manage`; `definition.release` is `automation:manage` (the key
catalogue: owner and administrators). Definitions carry no client, so the
registry is the business's; a holder at one client's scope is refused all
three (`tests/automations/c33-authority.test.ts`).

A person releases a definition version: the first release names a new
definition by `name` and `kind`, a later one names it by `definitionId`. The
version takes the next number, pins its bytes by digest and size, and lists
its inputs, its operations and the activation modes it permits. It never
changes after release (`definition_versions`, migration 20261005003850). Two
releases at once on one definition both land, on distinct numbers: the one
that finds its number taken asks again in its own transaction. The digest and
size are the caller's until AW-02's pinned read computes them from the bytes.

An activation is pinned to one version of its own definition, in a mode that
version permits (checked by the command and again by the database). Without an
`activationId` the change writes a new activation; with one it changes that
activation at the revision the caller read, compared in the update itself, so
two changes sent at one revision apply once. Changing a mode starts nothing:
no occurrence and no planned run, since a run needs an occurrence and C52-A's
standing approval (below). A change of the pin, mode, schedule or event, or a
switch off, ends the approval that stood.

Every value is checked against a closed grammar before anything is written,
and refused `FIELD_VALUE_INVALID` naming its field: a digest is 64 lower-case
hex digits, a mode, kind or mode list comes from its fixed set, an operation
or event kind is a dotted lower-case name, and a name or an input's key or
value is at most 200 characters of storable text (an allow-list of code points:
no control character, line break, bidi mark or override, or lone surrogate).
Another business's definition, version or activation answers exactly as a
fabricated identifier does.

| Operation             | Route                  | Body                                                                                        | Answer or refusals                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| --------------------- | ---------------------- | ------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `automation.registry` | `/automation/registry` | `{}`                                                                                        | `{ ok: true, definitions: [{ id, kind, name, versions: [{ id, number, contentDigest, contentSize, modes, releasedBy, releasedAt }], activations: [{ id, versionId, versionNumber, mode, everyMinutes, eventKind, enabled, changedBy, changedAt, revision, approval }] }] }`; `SCOPE_NOT_GRANTED` 403                                                                                                                                                                       |
| `automation.history`  | `/automation/history`  | `{ activationId, cursor? }`                                                                 | `{ ok: true, entries: [{ kind: 'occurrence', id, at, cause: { kind: 'scheduled', dueAt } \| { kind: 'event' }, outcome, dispatch, runId } \| { kind: 'change', id, at, command, actorId, actorKind, actorName }], next }`, newest first by time then id, 50 a page, `next` the cursor of the page after or null; `FIELD_VALUE_INVALID` 422 for a cursor no page gave; `NOT_FOUND` 404 naming `activationId` for an activation not in the business; `SCOPE_NOT_GRANTED` 403 |
| `activation.change`   | `/activation/change`   | `{ activationId?, versionId, mode, everyMinutes?, eventKind?, enabled, expectedRevision? }` | `{ activationId, versionId, mode, enabled }`; `FIELD_VALUE_INVALID` 422 naming the field; `NOT_FOUND` 404; `TRANSITION_NOT_PERMITTED` 409 for a mode the version does not permit or another definition's version; `VERSION_STALE` 409                                                                                                                                                                                                                                      |
| `definition.release`  | `/definition/release`  | `{ definitionId? \| name, kind, contentDigest, contentSize, inputs, operations, modes }`    | `{ definitionId, versionId, number }`; `FIELD_VALUE_INVALID` 422 naming the field; `NOT_FOUND` 404 for a definition not in the business; `VERSION_STALE` 409 when three releases in a row find their number taken                                                                                                                                                                                                                                                          |

## Standing approvals (C52-A)

Adopting a version, rolling back, revoking an approval and turning an
automation off are each `automation:manage`, held business-wide and never an
agent's; a holder at one client's scope is refused all four
(`tests/automations/c52a-authority.test.ts`). An adoption pins an exact
released version of the activation's own definition, in a mode that version
permits, and is the standing approval for every later occurrence on that pin.
A rollback adopts again the highest-numbered version below the pin that this
activation adopted before under an approval nobody revoked, recorded as
`rolled_back`; a version never adopted, or adopted and revoked, is never its
target. The newer version and every earlier adoption stay in history.
Revoking an approval is its own act and leaves the pin; turning an automation
off ends its approval with it, and so does any `activation.change` of the pin,
mode, schedule or event, or a switch off (the database's
`activations_approval_stands`). Only an automation that is on is approved:
adopting or rolling back one that is off is refused `TRANSITION_NOT_PERMITTED`
naming `enabled=false`. Each change is compared with the revision the caller
read, again under the activation's lock, so two sent at one revision apply
once. The caller's `automation:manage` grants are held from before any
automation row, so a revocation of one waits for the change; under the
activation's lock the key is asked again at the clock after the wait, so a
grant that ran out meanwhile refuses it, and a rollback picks its target
there, after any revocation of an approval that held the lock. Once its rows
are written, the change takes the audit chain's lock and asks the key a last
time at that clock: a grant that ran out while it waited there, or a session
signed out while it waited (`AUTH_SESSION_EXPIRED`), refuses it and nothing
applies. A repeat is
refused: a revoked approval, or an automation already off, answers
`TRANSITION_NOT_PERMITTED`; the same `operationId` sent again is replayed. The
registry shows each activation's
`approval: { id, versionId, act, decidedBy, revoked }`, or null.

An occurrence claimed while its activation is on under an unrevoked standing
approval is `approved` and names it. Dispatch rechecks, holding the
activation's lock, that the activation is on and that the approval is still
the one standing and unrevoked, and records once what it found
(`occurrence_dispatches`): a run started, or `activation_off`,
`approval_revoked` or `approval_ended`. An approved occurrence reaches no
route: the worker dispatches it with
`dispatchOccurrence(tx, id, occurrenceRunStarter(workerActorId))`, and AW-01 J
writes the run (RUNTIME.md, "An automation occurrence's run") from the facts
`readOccurrenceFacts` reads from these rows, refusing again an approval
revoked, ended or superseded since. A start J refuses writes nothing and
records no dispatch (`{ kind: 'refused', code }`), so the worker may try again.

C33's limits (`FIRING_LIMITS`, `automations/occurrences.ts`) are AW-01's
durable limits keyed by the business, so one business at a limit never delays
another. An occurrence past its activation's 60 an hour or its business's 600
is recorded `over_activation_rate` or `over_business_rate` and starts no run.
The business's activation runs in flight (not handed back or cancelled) are at
most 5: at the ceiling dispatch answers `{ kind: 'waiting' }` and writes
nothing. Its event intake holds at most 1,000 approved events not yet
dispatched: past that, the claim records the event `over_intake_bound`
(migration 20261006092531) and starts nothing. `waitingOccurrences` lists the
approved occurrences with no dispatch, oldest first: the queued events and the
runs waiting, which the worker dispatches again as runs finish, one
transaction per occurrence. A transaction claims and dispatches for one
activation only: each takes the activation's row, then these business-wide
locks, so a second activation's row after them is refused (`lockActivation`)
rather than left to deadlock with that activation's own writer.

| Operation              | Route                   | Body                                            | Answer or refusals                                                                                                                                                                                                                                                 |
| ---------------------- | ----------------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `activation.adopt`     | `/activation/adopt`     | `{ activationId, versionId, expectedRevision }` | `{ activationId, versionId, approvalId, act }`; `FIELD_VALUE_INVALID` 422 naming `expectedRevision`; `NOT_FOUND` 404; `TRANSITION_NOT_PERMITTED` 409 for another definition's version, a mode it does not permit or an automation that is off; `VERSION_STALE` 409 |
| `activation.roll_back` | `/activation/roll_back` | `{ activationId, expectedRevision }`            | as `activation.adopt`, with `act: 'rolled_back'`; `TRANSITION_NOT_PERMITTED` 409 when no earlier version was adopted and left unrevoked                                                                                                                            |
| `activation.turn_off`  | `/activation/turn_off`  | `{ activationId, expectedRevision }`            | `{ activationId, enabled: false }`; `FIELD_VALUE_INVALID` 422 naming `expectedRevision`; `NOT_FOUND` 404; `TRANSITION_NOT_PERMITTED` 409 when already off; `VERSION_STALE` 409                                                                                     |
| `approval.revoke`      | `/approval/revoke`      | `{ approvalId }`                                | `{ approvalId, revoked: true }`; `NOT_FOUND` 404; `TRANSITION_NOT_PERMITTED` 409 when already revoked                                                                                                                                                              |

## Custody (C31)

Three rows, `custody:manage` each and never an agent. [CUSTODY.md](CUSTODY.md)
has the table, the sealing and the compromise runbook.

| Operation      | Route           | Body                                                                                                | Answer or refusals                                                                                                                                                                                                                                         |
| -------------- | --------------- | --------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `secret.list`  | `/secret/list`  | `{}`                                                                                                | `{ ok: true, secrets: [{ id, name, clientId, state, setAt, lastUsedAt, revision }], canChange }` (`canChange`: the key is held business-wide); `SCOPE_NOT_GRANTED` 403                                                                                     |
| `secret.set`   | `/secret/set`   | `operationId`, `name`, `value` (one line of 8 to 8192 characters), `clientId?`, `expectedRevision?` | `detail: { secretId, name, clientId, state }`; `SCOPE_NOT_GRANTED` 403, `NOT_FOUND` 404 (`clientId` not this business's), `VERSION_STALE` 409, `GATE_SHUT` 409 (real data, first-client gate open), `FIELD_VALUE_INVALID` 422, `DEPENDENCY_NOT_LANDED` 501 |
| `secret.clear` | `/secret/clear` | `operationId`, `secretId`, `expectedRevision?`                                                      | `detail: { secretId, state }`; `SCOPE_NOT_GRANTED` 403, `NOT_FOUND` 404, `VERSION_STALE` 409                                                                                                                                                               |

No answer carries a value, and a refusal names the field, never what was sent.
No audit row holds a set's value either, a refusal's attempted values included.
A set's `expectedRevision` is the revision `secret.list` showed, or `0` for a
name the list did not hold: `0` is refused `VERSION_STALE` when the name exists.

## Connections (MP-14-7a)

The connector fleet on Connections & signal. The fleet is `connection:read`,
filtered in its statement by the scopes the caller holds it at: a client-scoped
reader sees the connections serving that client, and only that client in each
list. A client in a list is a client of this business by foreign key, shown by
its name. The repair is `custody:manage`, business-wide, never an agent. It
records `connector repair started` on a broken connection of this business at
its current revision and sends nothing: re-authorising is the broker's (AW-01),
behind the approval gate on that revision. The insert checks again that the
connection is still broken at that revision; one that healed or moved on since
the read is refused `TRANSITION_NOT_PERMITTED` or `VERSION_STALE` and records
nothing. Connection rows are written by MP-13-5 and the broker; this build only
reads them.

| Operation          | Route               | Body                                               | Answer or refusals                                                                                                                                                                                                                                                                                                                                            |
| ------------------ | ------------------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `connection.fleet` | `/connection/fleet` | `{}`                                               | `{ ok: true, connections: [{ id, connectorKey, label, authMethod, status, failureClass, cadenceMinutes, lastSyncedAt, lastAttemptAt, scope, readComponents, executeComponents, custody: { secretId, state }, clients: [{ id, label }], repairStartedAt, revision }], counts: { all, active, degraded, broken, clientConnections } }`; `SCOPE_NOT_GRANTED` 403 |
| `connector.repair` | `/connector/repair` | `operationId`, `connectionId`, `expectedRevision?` | `detail: { repairId, connectionId, connectionRevision, state: 'awaiting approval' }`; `SCOPE_NOT_GRANTED` 403, `NOT_FOUND` 404 (another business's, made-up or malformed alike), `TRANSITION_NOT_PERMITTED` 409 (not broken), `VERSION_STALE` 409, `FIELD_VALUE_INVALID` 422                                                                                  |

The custody field is a reference: the secret's id and whether custody holds a
value, never any part of one. No sealed column is read. It is shown only for a
secret the caller's scopes reach (a business-wide reader, a business-wide
secret, or one of the caller's clients'); a secret scoped to another client the
connection serves shows as `{ secretId: null, state: 'not set' }`.

### Graduation and standing mandates (MP-14-10a)

The per-client region of the same page. `connection.graduation` is
`connection:read`, filtered in each of its statements by the scopes the caller
holds it at, and answers every client those scopes reach at once, one with no
graduation row included, so choosing a client on the scope bar asks the server
nothing. Each client is a client of this
business by foreign key, shown by its name, with the scope list a mandate picks
from: the whole-account word `*`, one family word per class family
(`social.*`), then each class. A row's `state` is what its class earned
(`ready`, `short`, `mixed`, `never`, `none`) unless a live mandate changes it:
a live mandate filed by promoting that class shows `promoted`, and a live
refusal whose words cover the class holds a `ready` or `promoted` class as
`held`, naming the refusal in `heldBy`. Live is not revoked and not past
`expiresAt` on the database's clock. Graduation rows are written by the agent
loops (AW-01); mandates are filed and revoked by the four commands below.

| Operation               | Route                    | Body | Answer or refusals                                                                                                                                                                                                                                                                                                                                                                                       |
| ----------------------- | ------------------------ | ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `connection.graduation` | `/connection/graduation` | `{}` | `{ ok: true, clients: [{ id, label, scopes }], rows: [{ id, clientId, actionClass, classLabel, clearance, state, heldBy, neverWhy, promotedAt, approved, edited, rejected, since, note, revision }], mandates: [{ id, clientId, classes, refuses, ceiling: { amountMinor, currency } \| null, expiresAt, expired, label, graduationClass, authoredBy, createdAt, revision }] }`; `SCOPE_NOT_GRANTED` 403 |

Core's check at an effect (`standingMandateVerdict`, core-runtime) share-locks
the client's row, the class's graduation row and the client's not-revoked
mandates, in that order. Every mandate's insert takes the client's row `for no
key update` (`standing_mandates_lock_client`), and the mandate writers take it
first, so a revoke or a refusal being filed waits for an effect already past its
check, and the next check sees it. Its place in the global lock order is in
`core-runtime/src/locks.ts`. Expiry is judged on the database's clock
after that lock wait. A mandate word is `*`, a family word or an action class,
compared whole; the database refuses any other word
(`standing_mandate_words_known`). A live matching refusal wins
(`refused`); an approval covers only a class on the client's own list whose
record is not `never` (otherwise `not-graduable`), and only a value within its
ceiling in the same currency (`over-ceiling`, `other-currency`); anything else
is left to the ordinary gate (`none`). A malformed class, currency, client or
value throws before anything is read. A mandate is written once: the
application role may revoke it, never edit, backdate or revive it; each update
must move the revision by exactly one, and the database stamps the revocation's
time (`standing_mandates_written_once`). A graduation row's revision moves by one
or not at all. A class whose record is `never` shows
`never` in the region whatever is filed, as core treats it. No effect names an action class yet
(AW-01/AW-02), so today no mandate pre-approves anything.

Filing, revoking, promoting and demoting are `mandate:manage` business-wide, a
person's act and never an agent's, and in C59's money set, so a sign-in without
a second factor inside sixty minutes is refused `STEP_UP_REQUIRED`. Each command
locks the client's row, then the class's graduation row, then the mandate
(core's order), then asks `mandate:manage` again with the caller's grants held,
so a grant revoked before it refuses it. Once its rows are written, each takes
the business's audit chain lock, its last wait, and asks once more at that
clock: a grant that ran out meanwhile refuses `SCOPE_NOT_GRANTED`, and a session
signed out by then through any business its login reaches refuses
`AUTH_SESSION_EXPIRED`, holding the session's ending keys to commit, so a later
sign-out waits for it. Nothing is kept. A mandate is never edited: filed at
revision 1, revoked once at revision 2. Promoting files a one-class mandate for
a class that shows `ready`; demoting revokes the mandate that promoted it, also
while a refusal holds the class or its record has since turned `never`, so the
class does not run unattended again when the refusal ends or the record
recovers; each steps the graduation row's revision by one, as does revoking a
promoting mandate. A promote's or demote's audit event names the mandate it
filed or revoked, and so does its replay. Another business's client, class or
mandate answers exactly as a made-up or malformed identifier does. Classes are 1
to 20 picked from the client's own scope list, the ceiling is whole minor units
of a three-letter currency, `expiresAt` is `toISOString()`'s form for a year
from 0001 to 9999 and must be at least a minute past the database's clock, and
the label, trimmed, is 1 to 500 characters with no control character, line
break, bidi control or character that draws as nothing or as a blank (no
non-joiner, tag character, variation selector but U+FE0E-FE0F, space but U+0020,
unassigned or private-use code point; U+FE0E-FE0F only on a pictograph or
keycap, the joiner only inside an emoji sequence, at most four combining marks
on one character, and at least one character that draws); each refusal names its
field. A promote's label shows the class and client by name, or by identifier
where a name would not pass that rule.

A filing is filed once (#1427). `draftId` is the one id the screen makes for a
filing intent and sends on every retry of it, under any operation id. Under the
client's lock, a draft already bound to a mandate answers with that mandate
(`repeat: true`) when the values match, and is refused
`TRANSITION_NOT_PERMITTED` (`state=revoked` or `state=expired`) once the mandate
is revoked or expired, or `FIELD_VALUE_INVALID` (`draftId`) when the values
differ. An unbound draft is answered with the client's identical live mandate
if there is one (classes as a set, every other value whole), and only otherwise
files one; either way the draft is bound to it (`standing_mandate_drafts`, its
key through the client, written once). A repeat is answered only while its
mandate is still live after the last wait, else the filing is refused
`expiresAt`. The database refuses a second live identical mandate from any
writer (`standing_mandates_one_live_filing`, 23505).

| Operation            | Route                 | Body                                                                                                             | Answer or refusals                                                                                                                                                                                                                                                  |
| -------------------- | --------------------- | ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mandate.file`       | `/mandate/file`       | `operationId`, `clientId`, `draftId`, `classes`, `refuses?`, `ceiling` (none on a refusal), `expiresAt`, `label` | `detail: { mandateId, refuses, repeat? }`; `SCOPE_NOT_GRANTED` 403, `STEP_UP_REQUIRED` 403, `NOT_FOUND` 404, `TRANSITION_NOT_PERMITTED` 409 (draft already filed, mandate revoked or expired), `FIELD_VALUE_INVALID` 422                                            |
| `mandate.revoke`     | `/mandate/revoke`     | `operationId`, `mandateId`, `expectedRevision?`                                                                  | `detail: { mandateId, state: 'revoked' }`; `SCOPE_NOT_GRANTED` 403, `STEP_UP_REQUIRED` 403, `NOT_FOUND` 404, `TRANSITION_NOT_PERMITTED` 409 (already revoked), `VERSION_STALE` 409, `FIELD_VALUE_INVALID` 422                                                       |
| `graduation.promote` | `/graduation/promote` | `operationId`, `classId`, `ceiling`, `expiresAt`, `expectedRevision?`                                            | `detail: { classId, mandateId, state: 'promoted' }`; `SCOPE_NOT_GRANTED` 403, `STEP_UP_REQUIRED` 403, `NOT_FOUND` 404, `TRANSITION_NOT_PERMITTED` 409 (not `ready`), `VERSION_STALE` 409, `FIELD_VALUE_INVALID` 422                                                 |
| `graduation.demote`  | `/graduation/demote`  | `operationId`, `classId`, `expectedRevision?`                                                                    | `detail: { classId, mandateId, state }`, `state` the class's derived state after the revoke; `SCOPE_NOT_GRANTED` 403, `STEP_UP_REQUIRED` 403, `NOT_FOUND` 404, `TRANSITION_NOT_PERMITTED` 409 (nothing promotes it), `VERSION_STALE` 409, `FIELD_VALUE_INVALID` 422 |

## What agent runs cost (MP-14-9, MP-14-6)

Skill costing on Connections & signal (MP-14-9) and what our agents cost us
(MP-14-6), in money minor units per run, from the broker's model calls
(`listRunCosts`, `costs/run-costs.ts`). Both reads are asked by the scopes the
caller holds `finance:read` at, filtered inside the statement: a business-wide
holder sees every run, a client-scoped holder only the runs whose task names
that client, never the agency's own and, as the client view shows tasks, never
one on a trashed task, a map or a map's ticket. A caller holding it at no
business or client scope (a record scope names no run) is refused
`SCOPE_NOT_GRANTED`; then a key the read does not take is refused
`COMMAND_BODY_INVALID` 400 naming it, never ignored. A person's reads only: no
agent route. A run's client is
its task's client link, named in `clients`.

A run's cost is the sum of its settled calls; a run with any started call
still open (in flight, or its liability unknown) is unpriced, counted and in no
figure or total. A released call is a known zero, released on proof that
nothing happened. A skill's runs are those whose `definition_version` pin names
one of its versions; a run names one definition, so none is shared yet. Its
figure is a mean with the spread `lo` to `hi` from more than one priced run
(and `finishedMean` from more than one handed back), `one` for a single priced
run, `none` otherwise. The split's three buckets add back to its `runs` and
`total`. A skill's `usage: { measuredRuns, meanIn, meanOut }` takes the same
rule over the input and output units the priced settle recorded (0098): a mean
of each only from more than one priced run whose every settled call recorded
them. `models: { ids, unnamedCalls }`, on a skill and on each log row, lists
every exact model id its calls named and counts the settled calls that named
none. The process document is `{ available: false, reason }` until Docs exists.

| Operation             | Route                  | Body           | Answer or refusals                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| --------------------- | ---------------------- | -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `finance.skill_costs` | `/finance/skill_costs` | `{}`           | `{ ok: true, costing: { skills: [{ skillId, name, currency, runs, soloRuns, sharedRuns, unpricedRuns, tasks, figure, soloTotal, usage, models, document }], split: [{ currency, runs, total, solo: { runs, total }, shared, unattributed, unpricedRuns }] } \| null }`, `null` when nothing the caller may see has run; `SCOPE_NOT_GRANTED` 403                                                                                                                                                                                              |
| `finance.agent_costs` | `/finance/agent_costs` | `{ from, to }` | `{ ok: true, period: { from, to }, runs: [{ runId, taskId, agentActorId, attachment: { kind: 'client', id, name } \| { kind: 'agency' }, currency, cost, unpriced, startedAt, models }], byAgent: [{ agentActorId, currency, runs, unpricedRuns, total }], byAttachment: [{ attachment, currency, runs, unpricedRuns, total }] }`; `FIELD_VALUE_INVALID` 422 naming `from` or `to` unless both are ISO date-times with `Z` or an offset, `from` first, and naming both when more than 1,000 rows fall in the period; `SCOPE_NOT_GRANTED` 403 |

## Grants, tripwires and the night round (MP-14-8)

Connections & signal sections 006 to 008, one read on `connection:read`, never
an agent. Each list is filtered in its statement by the scopes the caller holds
the key at. A business-wide reader sees every row; a client-scoped reader sees
only the rows bound to one of their clients (a grant whose task carries that
client, a tripwire or a night round step naming it), never a fleet row nor a
grant on a trashed task, a map or a map's ticket, and a roster of only the
agents holding a grant it can see. The night round is the
latest round among the steps the caller can see. Every count is derived from
the rows beside it, and every row handed out counts toward the export-volume
signal.

A grant is a delegation, live while it stands as a call through it would: a
child whose parent ended first is taken back or ran out by what ended the
parent first, at that time and for that cause, and counts calls only until
then; a child's `expiresAt` is the earlier of its own expiry and its
parent's. `expiresAt` is when a grant was due to end. `endedAt` is when its
parent ended it, or when it was taken back or settled: handed back, or settled
when its agent was next minted a grant for the same purpose after it ran out.
It is null for a live grant and for one that ran out at its own expiry and was
never settled, and can fall before or after `expiresAt`. Its
client is its
purpose task's client, shown by its name (`label` null when no client row
answers the id); its `redemptions` are the applied calls its agent made on that task while
it held it, less the pickup that minted it. Nothing records what each call
reached, and the credential is never read. Tripwires and night round steps are
written by the checks and the round itself (`tripwires`, `night_round_steps`,
migration 20261005201200); the application role only reads them. Every
tripwire and step column drawn as words is `signal_text`, an explicit
allow-list (printable ASCII, Latin letters and signs, visible punctuation,
currency signs and arrows; a space only inside); a task cite is a task key
and a filed item a display id; a client named is a client of the same
business by foreign key. A grant's client label is the client's name as
`clients` holds it, outside that grammar.

| Operation           | Route                | Body | Answer or refusals                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ------------------- | -------------------- | ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `connection.signal` | `/connection/signal` | `{}` | `{ ok: true, grants: [{ id, agentId, purpose, collections, access: 'read' \| 'exec', client: { id, label \| null } \| null, grantedAt, expiresAt, endedAt, revocationCause, state: 'live' \| 'ran_out' \| 'taken_back', redemptions }], grantCounts: { live, ranOut, takenBack, liveExec }, tripwires: [{ id, what, rule, watching, state, blockedReason, firedCount, lastFiredAt, filedItem, filedNothing, note }], tripwireCounts: { armed, cannotBeArmed }, nightRound: { roundOn, steps: [{ id, at, tone, what, who, say, cite: { kind, ref, label } \| null }], notClean } \| null, roster: [{ agentId, active, liveGrants }] }`; `SCOPE_NOT_GRANTED` 403 |

### Aggregate board reads

`task.board` accepts either `{ "board": null }` for unboarded tasks,
`{ "board": "<task UUID>" }` for one board, or `{ "mode": "aggregate" }`
for open tasks across every board and unboarded tasks. Do not combine `board`
and `mode`. Optional `person` and `client` UUIDs intersect the chosen pool.
Aggregate requires business-wide `task:read`; explicit people also require
business-wide `person:read` and current membership. Clients must be currently
reached. Refused identities disclose no rows or counts. Aggregate excludes
completed, cancelled and parent-archived tasks; selected and unboarded reads
retain their existing state rules. Rank remains the reader's canonical rank.

Without `detail`, `limit` or `page`, the established `tasks`, `viewer`, `owed`,
`myAgents` and permitted `withheld` response remains. Paging uses those three operands
only. Todo evidence is batched over admitted tasks, with team-owed reply counts
kept separate from reader-specific inbox counts. Reads write their normal I13
audit event and authentication attempt, and change no task record.

Chat reaction counts name no participants. They are returned only inside the caller's readable messages. A departed member retains the existing historical message window but receives an empty reaction list. The chat page rereads followed conversations every 30 seconds, including reaction-only changes.

Chat sends accept optional `parentId` for a one-level reply to a live root in the same conversation and the caller's current join window. `chat.messages` returns `parentId` (null for roots); replies, unread counts and reaction access require both message and root to be readable. Mention recipients must also read the root. Unsent replies retain their root and operation identity through reload. Reply links include `conversation`, `thread` and the reply anchor. Threads use the same message records and 30-second reread, with no new realtime transport.

### Private client references

Reference writes require `questionnaire:write` at the client. The uploader alone can
resume, complete or annotate their reference, even when another person can write at
the same client. Agents cannot call these commands. All four are `client-data` and
pass the first-client gate. An archived client refuses writes with `CLIENT_ARCHIVED`.
An enrolled client login can use all four writes under its own client's
`questionnaire:write` grant; this does not grant access to another client's files.

- `reference.upload_start { operationId, clientId, originalName, type, byteCount, digest }`
  admits PDF, JPEG, PNG, WebP, UTF-8 plain text, Markdown, Word and PowerPoint, at most
  25 MiB per file. `digest` is `sha256:` followed by 64 lowercase hex characters.
  It creates a pending reference and returns `{ referenceId, status: "pending",
partBytes, parts: [{ partNumber, url, method: "PUT", expiresAt }] }`. Object keys
  contain business, client, reference and object UUIDs only. Part URLs last five minutes.
- `reference.upload_parts { operationId, referenceId }` returns `{ referenceId,
partBytes, held: [{ partNumber, byteCount }], signed: [{ partNumber, url,
method: "PUT", expiresAt }] }`. Explicit resume uses a new operation ID. A transport
  retry can reuse its operation ID. Both start and resume retries renew URLs after
  checking current uploader authority. Durable receipts never contain signed URLs.
  An upload the store no longer has is refused `UPLOAD_GONE` before any URL is signed.
- `reference.upload_complete { operationId, referenceId }` compares every part's size
  with the declaration before the store joins them, then the stored size and type. It
  scans nothing: it returns `{ referenceId, status: "waiting" }`, and the file is
  checked by the scanner (DATA.md, "Client reference files"). Asked again it answers
  where the file stands: `waiting`, `ready`, or `refused` with `refusal` (`virus`,
  `unreadable`, `mismatch` or `missing`). A mismatch, `UPLOAD_MISMATCH` or
  `TYPE_MISMATCH`, leaves no object and keeps the reference pending; remove it before
  starting again. Where the store no longer knows the upload, the object itself is
  asked for: a finish whose answer was lost goes on from it, `UPLOAD_GONE` says there
  is none, and `STORE_REFUSED` that the store did not say, so it can be asked again.
- Uploads have one switch, off as installed, and pause by themselves once the scanner
  has not been seen for 24 hours. Off, a start, a resume, the replay of either and an
  import's staging answer `MEDIA_STORE_OFF`. Paused, a start and an import's new file
  answer `UPLOADS_PAUSED` 409, and an upload that was begun can go on. Finishing,
  checking, listing, downloading and removing ask neither.
- A start sent again for a file that is whole answers its state and signs nothing.
- `reference.annotate { operationId, referenceId, field, value }` updates one field.
  `kind` takes `writing`, `visual`, `brand_asset` or `other`; `direction` takes `keep`,
  `partly`, `move_away` or `unsure`; `currentFit` takes `current`, `dated`, `moved_on`
  or `unsure`. `likes`, `dislikes` and `desiredChanges` take up to 10,000 characters.
  Each field uses last-write-wins. Responses contain the reference ID, field name
  and whether it changed, never the note value.

Every start, an import's among them, counts against the upload limits review media
has (`QUOTAS.mediaUploads`), in one pool with it: starts an hour for the actor, the
person and the business, and the business's declared bytes a day. The count is of
committed starts, taken under the business's lock before the store is asked. One past
a limit is refused `QUOTA_EXCEEDED` 429 with names `["mediaUploads", <holder>]`, where
the holder is `actor`, `person`, `business` or `businessBytes`. The caller's own limits
say how many seconds are left; the business's do not, as that would tell when somebody
else uploaded. That refusal is kept under its operation ID, so a later try is a new
start. A replay or a refused start counts nothing, and removing a reference does not
give its start back: the removal's receipt keeps the charge, and no answer shows it.

Upload start, parts, completion and import wait at most five seconds for each database
lock, once the caller's sign-in is resolved. One that lapses is a fault (503), not a refusal: nothing is changed, no lock is
kept, and the same operation ID can be sent again.

No reference holds up a brand voice submission, whatever its state: a submission
holds the answers, not the files.
List, signed read (`reference.sign_read`) and remove are described below. There is no fingerprint dependency on #2739. Storage activation remains the
operator's #2045 step; these commands do not provision a bucket or scanner.

### Reference lists and removal

`reference.list { clientId }` returns `{ ok: true, clientId, uploads, references }`
under `questionnaire:read` at that client. `uploads` is `open`, `paused` or `off`; it stands in
a person's answer, and an agent's does not carry it. Each
reference has its identifier, filename, type, byte count, digest, status, notes,
uploader and timestamps; a waiting one also `waitingSince`, a refused one `refusal`. A
reader leaves a status it does not know standing beside the others. The uploader sees
its own files in every state; teammates see ready files,
and one who holds `questionnaire:manage` there also sees every reference awaiting
removal, to retry it. An outside login sees only its
own uploads. `record.get` includes `referenceCount` for the same readable files,
or zero when the caller does not hold questionnaire read authority.

`reference.sign_read { referenceId }` returns `{ ok: true, referenceId, url,
method: "GET", expiresAt }` for a ready, scanned reference. The link is an
attachment download valid for 60 seconds, for exactly the object that was checked.
A file the caller's own list does not show, such as another person's unfinished upload,
returns `NOT_FOUND`, as an invented identifier does.
Every other file returns `REFERENCE_NOT_READY`, and so does a ready one whose object
at the store is another than the one checked, or gone; the operator is told of that
once (`stored-file-changed`). Storage which cannot provide a signed attachment
refuses the read. URLs are response-only.

`reference.remove { operationId, referenceId }` returns the usual write envelope
with detail `{ referenceId, clientId, removed: true }`. An outside login may remove its own
upload under `questionnaire:write`; a teammate needs `questionnaire:manage`.
Removal waits for note saves and signing reads, then commits status `removing`
with cleared scan evidence and a `reference.remove_prepared` audit event. That
preparation reserves the caller's operation identity without recording final
success. A second transaction rechecks authority, aborts any multipart upload,
removes the stored object, then deletes the row and records the final receipt.
A storage failure returns `STORE_REFUSED`; a database rollback or lost process
cannot restore the reference to ready after deletion. The uploader sees the
`removing` row and can retry removal, as can a teammate who holds
`questionnaire:manage` at that client, whoever uploaded it. Lists for other
teammates, signing and handoff attachments exclude it. Upload start/parts replay and completion refuse
`UPLOAD_NOT_OPEN`, so upload retries cannot make it ready again. A retry after
a failed final transaction can use the same operation identity; a stored
refusal needs a new identity. Archived clients cannot have references removed.

A delegated agent can list ready files and notes only while the client allows its trusted
server-bound provider. The reader holds that permission until its transaction ends;
withdrawal waits for an in-flight read, and a later read or replay is refused.
A missing provider binding fails closed pending #2954. A request cannot choose
its own provider. Agent downloads remain refused pending the policy in #3006.
These operations do not enable production storage or scanning.

## Media storage read-back

The operator command `media.store_read_back` records the configured bucket's
location and lifecycle under `settings:manage`. Read-back can run while
uploads stay off. See [Media storage read-back](MEDIA-STORE.md).

### Operator questionnaire handoff

`questionnaire.handoff { clientId, form? }` is an operator-only read under
`questionnaire:manage` at that client's party scope. `form` defaults to
`brand_voice`; `website_onboarding` selects that form's submissions. Client
logins and agents cannot call it. It takes no operation id and changes no
answers or submissions. Each call uses the existing read audit, naming the
operator and time, and the client on success, without recording answer text,
file names, notes or download URLs.

The read holds the access lock and the client lock used by answer, submission
and Reference changes. It checks manage authority again after the lock wait. It refuses
`VOICE_NOT_SUBMITTED` when no submission exists, `VOICE_NOT_READY` when live
answers fall below readiness, and `VOICE_ANSWERS_CHANGED` when the release or
answers differ from the latest snapshot. Foreign and out-of-scope clients
are indistinguishable from missing clients.

The answer is `{ ok: true, handoff: { clientId, form, submission, references, leftOut,
beingChecked, fingerprint } }`. `submission` carries its id, version, author, submission time and
answers. The typed reference manifest carries ready files, their notes and digests, and
a short-lived attachment download per file. Each file must belong to the requested
client. A ready file whose object at the store is no longer the one that was checked
never holds up the rest: `leftOut` names it, `{ referenceId, originalName, code:
"REFERENCE_NOT_READY", reason }`, with `reason` a plain sentence that says why and what
to do. While `leftOut` holds a file, `references` is not every ready file. A store that
is off or does not answer (`MEDIA_STORE_OFF`, `STORE_REFUSED`) and a right that ended
withhold the whole handoff. `beingChecked` is how many of the client's files are still
being checked. It is a number and never a name, as only the person who uploaded such a
file is shown it; read the hand-over again later to get them. Two empty lists and 0 mean
that the client has no ready references and none being checked. Submission fields are
explicit, without internal copy metadata.
For `brand_voice` alone, `fingerprint` is one
digest of the client, the release, the submitted answers and the files in
`references` with their notes. A voice pack made from this answer carries it back.
Submitting the same answers again gives the same fingerprint.

The existing CLI sends this same read:

```sh
pnpm cli questionnaire.handoff --json '{"clientId":"<client-id>","form":"brand_voice"}'
```

No model runs and no provider or AI-permission choice is part of this
operator-only operation.

### Voice packs

`voice_pack.publish { operationId, clientId, round, fingerprint, parts,
samples }` puts the brand voice pack prepared from a handoff on its client. It
is `questionnaire:manage` asked at that client's party scope: never a client
login's (`SCOPE_NOT_GRANTED`) and never an agent's
(`DELEGATION_EXCLUDES_OPERATION`). A client the caller's grants do not reach is
answered as an id naming nothing.

`parts` holds the thirteen guidance parts by name, each Markdown
(`VOICE_PACK_PARTS` in `packages/core-records/src/voice/pack-shape.ts`); only
`overrides` may be empty. `samples` holds sixteen writing samples, two for each
of eight jobs: `{ id, job, channel, audience, text, why, from_levers,
source_ids }`. A wrong field is `FIELD_VALUE_INVALID` 422, naming the part or
the sample's place in the list and never its text.

The client is locked, then the pack must match what the client holds:
`VOICE_NOT_SUBMITTED`, `VOICE_NOT_READY` and `VOICE_ANSWERS_CHANGED` as for the
handoff, and `VOICE_PACK_SOURCE_CHANGED` 409 when an answer, a file or its
notes changed after the handoff. The files are read as the handoff reads them,
so a client with files needs the reference store on (`MEDIA_STORE_OFF`). Round
0 is the first pack. Each later round is the next number, answers the client's
open request for a refined one (#4209) and keeps the ids of the sixteen samples;
without a request, or out of its turn, it is `VOICE_PACK_ROUND_NOT_OPEN` 409.
After the review is finished it is `VOICE_PACK_FINISHED` 409. A round already published is
`VOICE_PACK_ROUND_TAKEN` 409: a published pack never changes. An archived
client is `CLIENT_ARCHIVED` 409. A refusal writes no pack.

The pack is also filed as an ordinary Docs page in the client's own folder, in
the same transaction (#2934): titled by its round, a `##` section for each part
and every heading inside a part a `###`, the deepest the Docs editor saves. It is a new page every time, so
a page already there is never written over. The team edits it with
`docs.update_page`; an edit changes neither the pack nor what the client reads.
Filing it asks the publisher's `docs:write` too, so a publisher without it is
`SCOPE_NOT_GRANTED` 403, and parts too long for one page together are
`FIELD_VALUE_INVALID` 422 naming `parts`: either way no pack is written.

It answers `{ clientId, packId, pageId, round, version }`, never any of the pack. It is
audited and classed `client-data`, so the first-client gate stands in front of
it. A resend of one `operationId` answers as the first did. The command line
sends the package from a file:

```sh
pnpm cli voice_pack.publish --body-file <package.json>
```

`voice_pack.get { clientId }` answers `{ ok: true, clientId, standing, refinementsLeft, portrait,
pack, packReview }`. `standing` is `not_submitted`, `awaiting_preparation`, `ready_for_review`,
`being_refined` (a refined round is asked for) or `finished`; `refinementsLeft` is how
many more the client may ask for; `portrait` is a finished pack's portrait or null;
`pack` is null until one is published, then the latest: `{ packId, version,
round, publishedAt, parts, samples }`, each sample `{ id, job, channel,
audience, text, why }`. How a pack was made (its fingerprint, submission,
publisher, a sample's sources and the settings block at a part's top) is not in it. It is `questionnaire:read`
asked at that client's party scope: the client's own login, and a teammate who
may read the client's answers. A caller holding that key nowhere is
`SCOPE_NOT_GRANTED` 403, and a client the caller's grants do not reach is
answered as an id naming nothing. An agent is refused
(`DELEGATION_EXCLUDES_OPERATION`) until #4216.

`packReview` is the client's own review of that pack as saved, `{ samples: [{ sampleId,
verdict, note, revision }], feedback: { whatWorks, whatToChange, otherNotes, revision } }`,
to the client's own login alone; a teammate gets null.

`voice_review.verdict { operationId, clientId, packId, sampleId, verdict, note,
expectedRevision }` saves one sample's grade: `verdict` is `sounds_like_us`, `close`,
`not_us` or null, and a note saved with null is kept and does not count.
`voice_review.feedback { operationId, clientId, packId, whatWorks, whatToChange,
otherNotes, expectedRevision }` saves the overall feedback. Each text holds at most 5,000
characters. Both are `questionnaire:write` at that client's party scope and the
client's own login's alone (#2740): a teammate is `SCOPE_NOT_GRANTED` 403 whatever
they hold, and an agent `DELEGATION_EXCLUDES_OPERATION`.

`expectedRevision` is the revision the save was made on, 0 for what was never saved. A save
made on an older one is `VERSION_STALE` 409 naming `expectedRevision` and writes nothing;
`voice_pack.get` gives what is saved. Only the client's latest pack takes a review:
an earlier round is `VOICE_REVIEW_CLOSED` 409, any other `packId` `NOT_FOUND` 404,
and a sample the pack does not have `FIELD_VALUE_INVALID` 422 naming `sampleId`. The
answer names the client, the pack, the sample and the new `revision`, and neither
it, a refusal nor the audit carries a grade, a note or feedback. Both are classed
`client-data`, behind the first-client gate.

`voice_review.request_refinement { operationId, clientId, packId }` asks for a
refined round once all sixteen samples have a verdict, and
`voice_review.finish { operationId, clientId, packId }` finishes the review once
all sixteen are `sounds_like_us` (#4209). Both are the client's own login's
alone, as its grades are. `voice_pack.mark_ready { operationId, clientId, packId }`
is the team's finish, under `questionnaire:manage` at that client, never a
client login's or an agent's. Too few grades is `VOICE_REVIEW_INCOMPLETE` 409,
which says how many there are. A client may ask three times on one questionnaire
release; a fourth is `VOICE_REVIEW_NO_ROUNDS_LEFT` 409. Once a refined round is
asked for, its pack takes no more grades, no second request and no finish by the
team (`VOICE_REVIEW_CLOSED` 409); the client may still finish instead. While a
request is open, a later round of our own takes grades but neither another
request nor the team's finish (`VOICE_REVIEW_REQUESTED` 409). A finished pack
takes nothing at all (`VOICE_PACK_FINISHED` 409). All three are audited and classed `client-data`.

`voice_pack.feedback { clientId }` answers `{ ok: true, clientId, rounds }`, the
latest round first, each `{ packId, version, round, publishedAt, asked, requestedAt,
finished, samples, feedback }`: the client's review as saved, whether the client
asked for that round, and when it asked for the next. It is `questionnaire:manage` at
that client, a staff member's only, refused and answered as the handoff is.

`voice_pack.publish_page { operationId, pageId, expectedVersion, packId }` publishes a
voice pack's Docs page, as the team edited it, as the client's next round (#4234):
the only way an edit reaches the client. The client is the one the page's own key
names, never one the caller sends, and `questionnaire:manage` is asked at that
client, with `docs:write` for the new round's own page. A page out of the caller's
reach, one that is no voice pack's and a copy of one are answered as an id naming
nothing. `voice_pack.page { pageId }` answers, under the same key and a staff
member's only, what that would change: `{ ok: true, clientId, pageId, version, packId,
round, finished, changes }`, `packId` the latest pack it is held against, each change `{ part, title, before, after }`.

`expectedVersion` (its `version`) and `packId` are what that read gave. A page saved
since, or another pack published since on any release, is `VERSION_STALE` 409 naming
the one that moved. A
page outside its client's folder is `VOICE_PACK_PAGE_MOVED` 409, one that changes
nothing `VOICE_PACK_PAGE_UNCHANGED` 409, and one whose `##` headings are not the
thirteen parts', each once and in its own words, `VOICE_PACK_PAGE_SHAPE` 409,
naming the part. After the finish it is `VOICE_PACK_FINISHED` 409. A refusal writes
nothing and quotes nothing.

A part nobody changed keeps the last round's own text. The samples, their ids, the
submission and the fingerprint are the last round's. The round answers no request of
the client's, leaves an open one open and is not one of the three they may ask for;
earlier rounds and their grades stay. It answers `{ clientId, packId, pageId, round,
version }`, `pageId` the new round's page, and is audited and classed `client-data`.

`voice_pack.portrait { operationId, clientId, packId, portrait }` writes the portrait
of the client's finished pack (#4210), under `questionnaire:manage` at that client:
never a client login's or an agent's. Before the finish it is
`VOICE_PACK_NOT_FINISHED` 409, and a pack that is not the latest `NOT_FOUND` 404. The
portrait is Markdown of at most 20,000 characters: a one-line `#` headline, then the
`##` sections What you care about (three to five `- **Value.**` lines), How you sound,
What makes you the guide and In your own words (three to eight `>` quotes, each word
for word in the answers the pack was made from). Anything else is
`FIELD_VALUE_INVALID` 422 naming `portrait`, with the section or the quote's place and
never its text. Writing it again adds one, and the latest is read. The answer is
`{ clientId, packId }`.

## Media storage read-back

The operator command `media.store_read_back` records the configured bucket's
location and lifecycle under `settings:manage`. Read-back can run while
uploads stay off. See [Media storage read-back](MEDIA-STORE.md).

## Copying the voice app's References export

`reference.import` is a person-only operator command requiring business-wide
`questionnaire:manage`. The command line reads a private directory:

```sh
ops-astro reference.import --directory <export-directory>         # dry run
ops-astro reference.import --directory <export-directory> --apply # copy
```

The directory contains `manifest.json` and one file per source reference,
whose filename is its lowercase UUID. It must be owned by the operator and
have mode `0700`; the exporter writes files with mode `0600`. Links and
non-regular files are refused. No path from the manifest is opened.

The manifest format for voice-generator's file exporter is:

```json
{
  "format": "ops-astro-reference-export-1",
  "references": [
    {
      "voiceReferenceId": "11111111-1111-4111-8111-111111111111",
      "clientId": "22222222-2222-4222-8222-222222222222",
      "originalName": "Example.pdf",
      "type": "application/pdf",
      "byteCount": 123,
      "digest": "sha256:0000000000000000000000000000000000000000000000000000000000000000",
      "uploadedAt": "2026-01-01T00:00:00Z",
      "kind": "writing",
      "direction": "keep",
      "currentFit": "current",
      "likes": "A made-up note",
      "dislikes": "",
      "desiredChanges": ""
    }
  ]
}
```

The example's size and digest are placeholders. Each real entry must match
its bytes. Files are 1 byte to 25 MiB; manifests are at most 16 MiB and
10,000 entries. Names are non-blank and at most 255 characters. `kind` is `writing`,
`visual`, `brand_asset` or `other`; `direction` is `keep`, `partly`,
`move_away` or `unsure`; `currentFit` is `current`, `dated`, `moved_on` or
`unsure`. The other three notes are each at most 10,000 characters.
`uploadedAt` is a valid ISO UTC instant, no later than now. Extra fields and
duplicate source IDs are refused.

The CLI verifies each file's size and SHA-256 before sending metadata. It
stages files through `reference.import { operationId, phase: 'prepare',
clientId, files, apply }`, at most 20 files per call. Omitting `apply` means
preview. Preview uses the normal login, authority and real-data gate checks,
then rolls back its database work, including quota, operation and audit rows.
It opens no upload and writes no object.

With `apply: true`, preparation returns short-lived signed multipart PUTs.
Bytes go directly to those URLs, without API credentials, and redirects are
refused. The CLI then sends each client's source IDs in one
`reference.import { operationId, phase: 'complete', clientId,
voiceReferenceIds, apply: true }`. Completion uses the References upload
contract's size and type checks and leaves each file waiting for its own check, so it
counts it under `waiting`, not `copied`: a file is copied once it was found clean. Run
the import again, as a new run, to see how the waiting files went. One that was
refused is named under `refused` as `FILE_VIRUS`, `FILE_UNREADABLE`, `FILE_MISMATCH`
or `FILE_MISSING`, and is staged anew once its reference is removed. Each client's
finished files and six notes commit together. A client of another
business, an unknown client, an archived client or missing authority refuses
that client's whole call with its fixed code, as every identifier-bearing
command does; the CLI names each of that client's source IDs with the code.
Another client's refusal does not stop the rest.

Each file staged is an upload start and meets the upload limits. Past one, the
file is refused `QUOTA_EXCEEDED` by its source ID and nothing is opened for it.
Run the import again later as a new run, with a new operation ID, to stage it:
the same operation sent again repeats its first answer. Staging a pending copy
again counts nothing.

The printed receipt contains `applied`, `copied`, `waiting`, `skipped`, `planned`,
`refused` and their totals. Entries contain source reference IDs and fixed
fault codes, never names, notes, bytes or signed URLs. Operation receipts
retain source identities and regenerate upload URLs after current authority
checks. `reference.list` includes `copiedFromVoice` with the source ID,
original upload time and copy date for completed imports.

A source identity stays bound to its original client. A pending copy also
binds its manifest digest and can resume. The clean verdict of its check
records the copy date atomically. A completed identity is skipped,
even if later source notes change or someone removes its Ops Astro file, so
another import cannot replace their notes or restore a file they removed.
The import only reads the export. It never changes the voice database, storage bucket, manifest or source bytes.
Running the live copy remains a switch-on step after the source export and
storage prerequisites, the first-client gate and Nathan's go.
