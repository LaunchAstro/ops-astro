# Live board updates on the hosted site (#1277), rev7

Status: plan, after Sol's design check of rev5 ([#1277 comment](https://github.com/LaunchAstro/ops-astro/issues/1277#issuecomment-7477815036)) and fix check of rev6 ([#1277 comment](https://github.com/LaunchAstro/ops-astro/issues/1277#issuecomment-7478058187)). Rev7 answers the fix check's D32 to D34 and D10 in text only; it has had no Sol round of its own (the cap is two). Written from main `495f467e6` (7 Dec 2026). Revisions 1 to 4 never reached any branch; their Sol findings are on #1277. Every finding, LB-D1 to LB-D34, is answered in [the findings table](#sol-findings-lb-d1-to-lb-d34). Rev6 changes from rev5: publishing waits for commit time (D29), conversations reach the person through API-admitted topics only (D5), the key import and its power are stated as Supabase requires (D30), the CSP is left as it is (D31), the browser coalesces and paces its re-reads (D10), and the tests are split into feature reds and regression guards (D26).

## Main as it is

- The hosted site runs the API as a Vercel function (`apps/api/function.ts`) that mounts no live route. The browser's one stream (`apps/web/src/data/live.ts`) gets a bare 404, answers `no-channel`, and every followed page re-reads on the 30-second floor. The header shows freshness, not "Reconnecting".
- The self-hosted server (`apps/api/server.ts`) keeps the SSE stream: `LISTEN ops_astro_live`, `live-follow.ts` re-asks admission before each frame, `live-board.ts` digests what the reader can see. This plan leaves that path as it is.
- Realtime is on main server side only: route B's carriage (`apps/api/model-carriage.ts`, `apps/model-agent/carrier.ts`) and its policies on `realtime.messages` (`migrations/20261013010300_carry_join_policy.sql`). The project's publishable key is already public: `/api/sign-in` hands it to any caller (`apps/api/server.ts:336`).
- The page CSP (`apps/web/index.html`) has no `connect-src`, so the page may already connect to any origin. One built artefact is promoted across environments, and the sign-in origin is found at run time.
- Every task and conversation change already goes through one row: the triggers in 0035, 0065 and 20261006235000 upsert `public.live_changes (business_id, subject_kind, subject_id)` and update it only `where changed_xid <> pg_current_xact_id()`: one write per subject per transaction. Inbox items (0043) and priority stages (20261011105055) notify `pg_notify` directly.
- `tests/support/realtime-shim.sql`, `realtime-database.ts` and `realtime-hub.ts` (route B) stand in for Realtime on plain Postgres. The hub asks `ops_carry_may_join` by name and fills in an `amr` the caller did not give; the shim's `realtime.send` throws where upstream's catches the error and raises a warning.
- Pages under `useBoardProjectionRead` and the rollups (`rollup-floor.ts`) keep their own 30-second floor whatever the stream does.

## Planning calls (06:12Z), as given

1. Messages carry a topic and a revision only, never record content. The page re-reads through the API.
2. Private channels per business and topic, authorised by policies on `realtime.messages`. No page can join another business's or client's channel. Tested with two businesses.
3. Published after the write commits, at most once per commit, never before.
4. `live.ts` stays the one hub: Realtime becomes its hosted transport. Topics, the re-read and the floor stay. The CSP gains the Realtime `connect-src`.
5. Presence (C2) waits.

Two departures, raised here as the builder may:

- **Call 3: the database publishes, not the API process.** Realtime's database broadcast (`realtime.send`) writes to `realtime.messages` inside the writing transaction, and Realtime delivers it from the write-ahead log, so it goes out only after commit and never for a rolled-back write. An API-side send would need every command to report what it changed, and a Realtime secret key in the function. The triggers already know every change.
- **Call 4: the CSP is not changed.** With no `connect-src` today, the page can already reach the Realtime host. Adding the directive would be the first connect restriction, and its origins (sign-in provider, API, Realtime) are only known at run time while one artefact is promoted across environments (LB-D31). Tightening the CSP with a run-time header and a browser proof is a follow-up ticket, not this one.

## The shape in one paragraph

At commit, one deferred trigger on `live_changes`, plus small triggers on the inbox, priority, membership and access stores, call one emitter that sends a content-free broadcast to a handful of private topics for the change's business and scope. A signed-in page asks the API for a short-lived Realtime token naming exactly the topics the API's own admission checks allow it now. The browser holds that token in memory, joins those private channels, and turns each broadcast into the same `changed`, `inbox` or `closed` the SSE stream gives today, coalesced and paced. A policy on `realtime.messages` admits a join only if the topic is listed in a token this API signed. When Realtime is down or not configured, the hub falls back to the floor exactly as hosted pages do now.

## Topics

All topics are private and start `live:<business>:`. The emitter sends to them; the token lists them; nothing else uses them.

| Topic                       | Sent when                                                                                                                        | Who the API lists it for                                                                            |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `live:<b>:board`            | any task change in `b`                                                                                                           | an internal reader holding a business-wide task read (`readScopes(...).business`)                   |
| `live:<b>:party:<c>`        | a change to a task whose client (`uuid_7`) is `c` at commit, or was `c` at any point in the transaction                          | an internal reader with a party grant on `c`                                                        |
| `live:<b>:map:<m>`          | the same for a ticket on map `m` (`uuid_4`, under `mapTicketCondition`), and any change to map `m`'s own record                  | an internal reader whose map grants reach `m` (`REACH`)                                             |
| `live:<b>:task:<t>`         | a change to task `t` or a record naming it                                                                                       | a reader the task route admits today (task detail), and a holder of a record grant on `t`           |
| `live:<b>:conversation:<v>` | a change to conversation `v`, its messages or its membership                                                                     | a reader the conversation route admits today (`live-chat.ts`: current member holding the chat read) |
| `live:<b>:person:<p>`       | `inbox`: `p`'s inbox changed. `joined`: `p` became a member of a conversation. `access`: a row `p`'s access is read from changed | `p` alone, signed in as themselves                                                                  |
| `live:<b>:settings`         | the priority stages changed                                                                                                      | any internal reader the board admits                                                                |

Page topics map to channel topics in the API, never in the browser. `board` expands to the board, party, map and record-grant topics the reader holds, the conversation topics of every conversation the conversation route admits them to (for the Team chip), and their own person and settings topics. `task:<t>` expands to the task and settings topics. `conversation:<v>` expands to the conversation topic. A reader restricted to one client never lists, and the policy never admits, a topic for another client or business. A person whose chat read is taken away stops getting conversation topics at the next mint, however many other grants they keep (LB-D5).

`joined` tells a person only that their own membership row was written. It names no conversation and carries nothing; it makes the page re-mint, so a newly admitted conversation's topic is joined and read. A person whose chat read was taken away gets the prompt, re-mints, and is listed nothing new.

Broadcast payload: `{"r": "<uuid>"}`, one random id per transaction (the revision; upstream `realtime.send` adds its own `id`). It carries no record id beyond the topic name, no count, no transaction id (which would leak write volume across businesses) and no time.

## Publishing (PR 1)

One migration, `migrations/<timestamp>_live_realtime_publish.sql`, and test support.

- `public.ops_live_emit(topic text, event text)`: `security definer`, owned by the migration owner, `set search_path = pg_catalog, public`. It returns at once where `to_regnamespace('realtime')` is null (plain Postgres, the self-hosted server). Otherwise it calls `realtime.send(jsonb_build_object('r', <txn id>), event, topic, true)` once per topic and event per transaction: a transaction-local set kept with `set_config('ops.live_sent', ..., true)`, which a rolled-back savepoint restores along with its `realtime.messages` rows.
- Execution: `revoke all ... from public`; then, each inside `if exists (select 1 from pg_roles where rolname = ...)`, revoke from `anon` and `authenticated` and grant to `ops_astro_app` and the other roles that run the publishing triggers today. No role is assumed to exist (LB-D6).
- **At commit, not at first write (LB-D29).** `live_changes_emit` is a constraint trigger, `after insert or update on public.live_changes deferrable initially deferred for each row`. `live_changes` is written once per subject per transaction, so one event is queued per subject, and it runs at commit, after every statement. It then reads the task's final client and map (security definer) and sends `changed` to the board, party, map and task topics, or for a conversation to its conversation topic. A conversation created with its record first and its members and first message after is published once, with everything in place. Nothing in the app runs `set constraints ... immediate`; a structural test keeps it that way.
- **Scope moves.** A row trigger on `public.records` for tasks, `when (old.uuid_7, old.uuid_4) is distinct from (new.uuid_7, new.uuid_4)`, sends to the old party and map topics as it fires. A task moved from client 1 to client 2 to client 3 in one transaction tells clients 1 and 2 from this trigger and client 3 from the commit-time one. A map record's own change (its type included) sends to that map's topic.
- **Membership.** `live_conversation_members()` already stamps the conversation through `live_changes` when a member joins or leaves, and stays as it is. A new constraint trigger on `public.team_conversation_members`, `after insert or update ... deferrable initially deferred`, sends `joined` to `live:<b>:person:<p>` at commit when that row's `left_at` is null.
- `live_inbox_topics()` and `live_priority_stages()` gain one `perform ops_live_emit(...)` beside their `pg_notify`, to the person topic (`inbox`) and the settings topic.
- **`access`.** Row triggers send `access` to the person topic, in every business the row reaches, when any of these changes: `public.grants` (the grant's subject, and the people whose delegated grants derive from it), `public.memberships`, `public.actors`, `public.person_logins`, `public.actor_logins`, `public.access_endings`, `ops.ended_provider_sessions` and the session store `ops.session_refusal` reads (20261013044500). That is every store `effectiveGrants`, `readScopes`, `REACH`, `live-chat.ts` and login resolution read; PR 1 has a test per store, and a structural test that fails when one of those readers names a table that has no `access` trigger.
- `pg_notify` stays, so the self-hosted SSE path is unchanged.
- Receive policy, inside the same `realtime`-exists guard: `create policy ops_live_receive on realtime.messages for select to authenticated using (extension = 'broadcast' and realtime.topic() like 'live:%' and public.ops_live_may_receive(realtime.topic()))`. `ops_live_may_receive` reads `request.jwt.claims` and is true only when `iss` is `ops-astro-live`, `aud` is `ops-live`, `ops_live.b` is the topic's business and the topic is in `ops_live.t`. No insert policy: browsers never send.
- **Test support (LB-D7).** `realtime-shim.sql`'s `realtime.send` catches an insert error and raises a warning, as upstream does, and adds `id` to the payload. `realtime-hub.ts` asks the policy through `realtime.messages` under the `authenticated` role with the claims exactly as given (no filled-in `amr`), instead of naming `ops_carry_may_join`, so route B's cases and these share one judge. Route B's tests keep passing with their own claims passed in full.

Tests. **Feature reds** fail on main because nothing is published or admitted:

- Two businesses, A and B: one write in A puts messages on A's topics only. A B token passes `ops_live_may_receive` for no A topic. A party-scoped token for client 1 passes for no client 2 party topic, no task topic outside its list, and not the board topic.
- Three updates to one task in one transaction give one message per topic.
- Moves: a task moved from client 1 to client 2 in a later statement of the same transaction puts one message on each party topic; three hops put one on each of three.
- A direct conversation created with an unmentioned first message: one message on the conversation topic and one `joined` on each new member's person topic, written after the members.
- Each access store: a change sends `access` to that person's topic.
- Every payload's keys are a subset of `{r, id}`.

**Regression guards** pass on main and must keep passing:

- A rolled-back savepoint, and a rolled-back transaction, leave no message.
- Plain Postgres (no `realtime` schema, no `anon`, no `authenticated`): migrations apply and every write works.
- A send error in `realtime.send` (shim made to fail) does not fail the write.

About 380 product lines (the migration and test support), 500 test lines. Variant production. Stands alone: with no token yet, nobody can join a `live:` topic. Each broadcast is billed as one message even with no listener, which the cost section counts.

## The token (PR 2, hardened)

- **Who mints:** the API, on `POST /person/<business>/live/realtime` with body `{"topics": [...]}` (the page topics, 1 to 32, as `topicsOf` checks them today). The route resolves the cookie session as every other route does, then runs today's admission checks in their own transactions: `joinLiveBoard`, `readScopes` (with `REACH` for maps) and the conversation route's check for `board`; the task route's check for `task:<t>`; the conversation route's for `conversation:<v>`. It signs nothing it has not admitted.
- **What it signs:** an ES256 JWT, header `kid` from `LIVE_REALTIME_KEY_ID`, signed with `LIVE_REALTIME_SIGNING_KEY` (a P-256 private JWK; Bitwarden names only). Claims: `iss: "ops-astro-live"`, `aud: "ops-live"`, `role: "authenticated"`, `sub`: the person id, `iat`, `exp`, and `ops_live: {b, t: [channel topics]}`. No `session_id`, `email`, `amr` or `aal`.
- **Lifetime:** `exp` is the earliest of `iat + 300` seconds and the earliest `expires_at` of the grants that admitted any listed topic. A request that would list over 64 channel topics is refused with `too-many`, and the page stays on the floor.
- **Answer:** `{token, exp, url, apiKey, topics: {<page topic>: [channel topics]}, refused: [page topics]}`. `url` and `apiKey` are the existing `SUPABASE_REALTIME_URL` and `SUPABASE_PUBLISHABLE_KEY`. Refused page topics get `closed`, as SSE says it today. `Cache-Control: no-store`. The token never goes into a log, trace, error or URL.
- **Our API refuses the live key.** `createSupabaseVerifier` already requires GoTrue's issuer and `aud: authenticated`. It also refuses any token whose header `kid` is `LIVE_REALTIME_KEY_ID`, so even a token forged with the live key and GoTrue's claims never signs anyone in to our API. `LIVE_REALTIME_KEY_ID` is read on its own: set with no signing key, minting is off and the refusal still holds. It is set and deployed before the key is imported, and stays set for good, through rollback, revocation and the API's 10-minute key-set cache (LB-D34).
- **Where Realtime learns to trust it (LB-D30):** Supabase imports a signing key only as its private JWK. Nathan imports the private JWK into the Supabase project as a **standby** key and never rotates to it. Supabase then publishes its public half in the project's JWKS, and Realtime verifies tokens signed with it. The private key is then held in three places: Supabase (not extractable once imported), Vercel's encrypted production settings, and Bitwarden. It is never written to a repository, a log or a lane's disk.
- **Absent settings:** with either setting unset the route answers a bare 404, which the browser reads as `no-channel`, as it does today.
- **Where the browser holds it:** in one variable inside the transport module. Never in `localStorage`, `sessionStorage`, a cookie, a URL or the console.

What the key can do if it leaks, stated plainly for the director and Nathan. Any key in the project's JWKS can sign a token for any Postgres role, `service_role` included, with any claims, GoTrue's included. Every Supabase service that verifies against the JWKS would accept such a token: the Data API, Storage, and Realtime, route B's carriage joins included for a person whose live session id the holder knows. Our own API would not, because of the `kid` refusal above. The function's database URL is a restricted role, so the key is more powerful than anything the function holds today; it is as powerful as the project's service role key. Switch-on step 2 checks that the Data API exposes nothing to `anon` or `authenticated`. Recommendation: accept, with the custody above, because Realtime trusts nothing narrower. That is Nathan's call.

Tests. **Feature reds** run against a function composition with the two settings set, so on main each fails at the missing route (404) and after PR 2 at its own assertion. Each also carries a mutation proof in the PR: the check it names is removed and the test fails at its assertion, not at the route.

- Two businesses: a B session asking for an A topic gets it in `refused`, and the signed `t` holds only B topics. A party-scoped reader asking for `board` gets only their party topics.
- A revoked grant, an ended session, a deactivated actor and a revoked chat read each drop the matching topic from the next mint, or refuse the call.
- A grant expiring in 60 seconds caps `exp` at that time.
- A token signed with the live key, carrying GoTrue's issuer, audience and claims, is refused by the API as a bearer and as the session cookie, both with the signing key set and with only `LIVE_REALTIME_KEY_ID` set (minting off, the rollback state).
- A malformed `LIVE_REALTIME_*` setting stops start-up, naming the setting and never its value (as `model-carriage.ts` does); main ignores these settings.
- `ops_carry_may_join` refuses a minted token (no first-factor sign-in time in `amr`).
- A planted key marker never appears in logs, errors or the response, the refusal paths included.

**Regression guard:** the function composition without the settings answers 404 on the route.

About 450 product lines, 550 test lines. Variant **hardened**: the full builder-Sol loop, the race attack, the director read and Nathan's go before it deploys.

## The browser (PR 3)

- `apps/web/src/data/live-realtime.ts`: an `OpenTopics`-shaped transport for `createLiveHub`. It mints for the hub's topic set, opens one `RealtimeClient` (the pinned `@supabase/realtime-js` 2.117.2, already in the lockfile) and joins one private channel per channel topic. `hubOf` picks it when the mint route answers, and keeps SSE when it answers 404 (self-hosted). With both absent, the result is `no-channel` as today.
- Events map to today's names: `changed` on a channel tells the page topics that channel serves `changed`; `inbox` on the person topic tells `board` followers `inbox`; `settings` tells every followed topic `changed` (LB-D20); `joined` and `access` re-mint at once.
- **Coalesced and paced (LB-D10, LB-D32, LB-D33).** De-duplication is per page topic and event kind: one `changed` reaching `board` through two channels (a reader holding both the board and a party topic) is told once, but an `inbox` and a `changed` from the same transaction are two kinds and both are told, whichever arrives first. Pacing never drops a kind: while a page topic waits, its pending kinds are kept, `changed` and `inbox` alike. Each page topic is told at once on its first event; an event arriving within 3 seconds of the last telling is told when those 3 seconds end. A change therefore reaches a healthy page within 3 seconds plus its read. Hidden tabs are told nothing until shown, as today.
- **Recovery (LB-D1).** Every `SUBSCRIBED`, the first join and each automatic rejoin, tells that channel's page topics `changed`, as today's `resync` does on joining. Each scheduled re-mint (every 240 seconds) also tells every followed page topic `changed`. A broadcast lost on a connected socket is therefore caught within 240 seconds, and one lost while disconnected is caught when the channel rejoins.
- Re-mint every 240 seconds, when the topic set changes, and on `joined` or `access`. Then `setAuth(token)`, which makes Realtime re-check every joined channel. Channels newly listed are joined; a page topic that comes back `refused` is left, and its followers hear `closed` (LB-D11's drop is today's `#closed` set).
- Down: a mint refused for the session behaves as today's refusal. A socket that fails to connect, or drops for longer than one rejoin, turns the floor on and leaves `downSince` null. The header then reads as hosted pages read today, and the floor re-reads every 30 seconds.
- CSP: unchanged (see the departure from call 4).

Tests (vitest, a fake Phoenix server, entered through main's `hubOf`). **Feature reds** fail on main because the hosted join answers `no-channel`:

- Two tabs, one per business: a broadcast on A's topic reaches tab A only. A token for B listing an A topic is refused by the fake server's policy check, which is the same function.
- A tab whose grant is revoked: after `access`, the re-mint drops the topic and the tab hears `closed`, and later broadcasts on that topic reach it no more.
- A rejoin after a dropped socket re-reads each followed page once.
- A broadcast dropped by the fake server on a connected socket is recovered at the next scheduled re-mint.
- One broadcast on two channels serving `board` gives one re-read; ten broadcasts in five seconds give two.
- An assignment to the watching person: its `inbox` arrives before its `changed` on another channel, and both the inbox panel and the board projection re-read (LB-D32).
- A second commit lands 100 ms after the first event's read starts: its re-read starts within 3 seconds (LB-D33).
- A `joined` prompt re-mints, joins the new conversation topic and re-reads the Team chip.

**Regression guards:** socket refused, the floor re-reads at 30 seconds and the header says what it says today; the token is never written to storage or the console.

About 480 product lines, 500 test lines. Variant production.

## Losing access

When access goes, the API stops listing the topic at the next mint, and Realtime re-checks on every `setAuth`. That holds for every topic, conversation topics included, because every topic, the person's own included, is listed only by the API's current admission checks. An honest page re-mints within seconds of the `access` or `joined` prompt, and at worst within 240 seconds. A tampered page that keeps an old token is cut off by Realtime when that token expires: at most 300 seconds, or the grant's own expiry if sooner. Until then it can hear only `{r}` on topics it was admitted to, and every re-read is refused by the API. That is the whole residual. The SSE stream re-asks before every frame; Realtime caches a join until the token changes or expires (Supabase's documented behaviour), so an exact fence would need per-person publishing that works out who can read each task in SQL, a second copy of the read rules. Recommendation: accept the 300-second content-free residual. That is the director's call.

## Order, review and switch-on

1. PR 1 and PR 2 are built side by side, each from main. PR 3 starts from main once PR 2 lands, because it uses PR 2's answer type in `packages/core-wire`. No stacks.
2. Each PR gets `## Held` and `BLOCKED director-read` (data separation). PR 2 also runs the race attack and the full loop.
3. Trial on the M5 test copy (hosted-like: the function composition, the test database with the Realtime image, two test businesses). Needs disk at 12G free or more. If it is short, `ASK OA-Orchestrator`.
4. Switch-on, all production steps, none by a lane:
   1. **Nathan (owner step):** make the P-256 key and save it in Bitwarden. Set `LIVE_REALTIME_KEY_ID` alone in Vercel production and deploy (minting off, the refusal on). Then import the private JWK as a **standby** signing key in the Supabase project, and set `LIVE_REALTIME_SIGNING_KEY` in Vercel production.
   2. **Nathan, with the director reading out:** in Supabase, confirm Realtime "Allow public access" is off (route B already uses private channels only), the spend cap is on, and the Data API exposes no table to `anon` or `authenticated`. In Vercel, decide the spend-management budget and whether reaching it pauses production (see [Cost and ceilings](#cost-and-ceilings-lb-d10-lb-d25)).
   3. **Deploy on Nathan's go** (PR 2 is hardened): migrations go out with the release as usual.
   4. **Director, after deploy:** two tabs, a task changed in one shows in the other within a few seconds. Signed-out probes only; no agent enters Nathan's sign-in.
   5. **Rollback:** unset `LIVE_REALTIME_SIGNING_KEY` only. The route answers 404 and pages fall back to the floor; `LIVE_REALTIME_KEY_ID` stays set, so the API keeps refusing the key. Removing the standby key from Supabase (Nathan) ends the key's trust elsewhere.

## Cost and ceilings (LB-D10, LB-D25)

Figures are for about 10 people, three tabs each, one visible.

- **Supabase Realtime:** Pro includes 500 peak connections and 5 million messages a month. One socket per tab: about 30 connections. Each broadcast counts once sent and once per listener. About 2,000 writes a day × up to 4 topics × (1 + about 3 listeners) is about 1 million a month. With the spend cap on, going over is refused, not billed, and pages fall to the floor.
- **Vercel, today:** each visible followed page re-reads every 30 seconds whatever happens, so 120 re-reads an hour per page, each one to several API reads.
- **Vercel, with this:** one mint per tab every 4 minutes (15 an hour), one full re-read per page every 4 minutes for recovery (15 an hour), one mint for each `joined` or `access` prompt (each one a membership or access change, rare), and event re-reads capped at one per page topic and kind per 3 seconds (at most 1,200 an hour, only while its records keep changing). Board projections and rollups keep their own 30-second floors as today. A quiet page costs about a quarter of today's floor. A visible page whose records change faster than every 3 seconds for a whole hour costs up to ten times it; a team of about 10 writes in bursts, so this is a ceiling, not an estimate.
- **Ceilings:** the Supabase spend cap (a hard stop), and the 3-second pace in the browser. Vercel has no hard stop: a budget only warns unless Nathan has it pause production, and Vercel checks spend every few minutes, so some overage can land before a pause (LB-D10). The lane cannot see Vercel's included usage. So "spend 0" is an expectation, not a guarantee: typical use costs less than today's floor, and the worst case above is the ceiling. **Owner decision (switch-on step 2):** accept that, with a budget and the pause on, or ask for a longer pace.
- **Flooding:** the publishable key is already public on main (`/api/sign-in`). Anyone holding it can open Realtime sockets and use up the project's shared connection quota, which route B also needs. Supabase offers no reserved share. With public access off, such a socket can join nothing. This ticket adds about 30 legitimate connections of the 500. Named residual, the same as main's today.

## Sol findings LB-D1 to LB-D34

| Finding                            | Status in rev7                                                                                                                                                                                                                                                                               |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1 lost Team update                | Closed: a broadcast lost on a connected socket is recovered at the 240-second re-mint re-read; one lost while disconnected at rejoin. PR 3 tests.                                                                                                                                            |
| D2 commit de-duplication           | Closed (rev5, Sol).                                                                                                                                                                                                                                                                          |
| D3 reconnect observation           | Closed (rev5, Sol).                                                                                                                                                                                                                                                                          |
| D4 admission after wait            | Out of scope: self-hosted SSE only, left unchanged. A new ticket is opened with the plan's acceptance and its number goes in the PR's `Left undone`.                                                                                                                                         |
| D5 delivery fence                  | Person topics no longer carry conversation activity: conversation topics are listed only by the conversation route's own check, so a revoked chat read ends at the next mint. What remains is the 300-second old-token residual in [Losing access](#losing-access), for the director's read. |
| D6 emitter authority               | Closed (rev5, Sol).                                                                                                                                                                                                                                                                          |
| D7 proof hub                       | Closed: shim catches send errors as warnings and adds `id`; hub passes claims as given; the migration is named.                                                                                                                                                                              |
| D8, D9                             | No longer apply (rev5, Sol).                                                                                                                                                                                                                                                                 |
| D10 spend bound                    | Still open for Nathan: Vercel has no hard stop. Counted in [Cost and ceilings](#cost-and-ceilings-lb-d10-lb-d25) with a 3-second pace, typical cost under today\'s floor, worst case ten times it; owner decision at switch-on.                                                              |
| D11 read-refusal feedback          | Closed (rev5, Sol).                                                                                                                                                                                                                                                                          |
| D12, D13                           | No longer apply (rev5, Sol).                                                                                                                                                                                                                                                                 |
| D14 cross-client board timing      | Closed (rev5, Sol).                                                                                                                                                                                                                                                                          |
| D15 behavioural red                | Closed (rev5, Sol).                                                                                                                                                                                                                                                                          |
| D16, D17                           | No longer apply (rev5, Sol).                                                                                                                                                                                                                                                                 |
| D18 carriage reach                 | Closed: `ops_carry_may_join` refuses a token with no first-factor sign-in time; PR 2 test.                                                                                                                                                                                                   |
| D19                                | No longer applies (rev5, Sol). Coalescing is per page topic only.                                                                                                                                                                                                                            |
| D20 priority reach                 | Closed (rev5, Sol).                                                                                                                                                                                                                                                                          |
| D21                                | No longer applies (rev5, Sol).                                                                                                                                                                                                                                                               |
| D22 access changes                 | Store-by-store list given under Publishing, with a structural test that fails on an unlisted store.                                                                                                                                                                                          |
| D23                                | No longer applies (rev5, Sol).                                                                                                                                                                                                                                                               |
| D24 departed conversation          | Closed (rev5, Sol); loss of chat read without leaving is D5's, now closed at the next mint.                                                                                                                                                                                                  |
| D25 anonymous carriage denial      | Claim withdrawn: the key is public on main. Connection-quota residual named, unchanged from main.                                                                                                                                                                                            |
| D26 proof baselines                | Tests split into feature reds and regression guards; PR 2's tests run with the settings set and carry mutation proofs.                                                                                                                                                                       |
| D27, D28                           | No longer apply (rev5, Sol).                                                                                                                                                                                                                                                                 |
| D29 first-write fan-out            | Closed: publishing is a deferred constraint trigger that runs at commit; moves publish every scope held in the transaction. PR 1 tests.                                                                                                                                                      |
| D30 public-half import             | Closed: the private JWK is imported, custody in three named places, its full power stated, our API refuses its `kid`.                                                                                                                                                                        |
| D31 runtime CSP origins            | No longer applies: the CSP is unchanged; a run-time `connect-src` is a follow-up ticket.                                                                                                                                                                                                     |
| D32 event-kind de-duplication      | Rev7, no Sol round: de-duplication per page topic and kind; pacing keeps every pending kind. PR 3 test.                                                                                                                                                                                      |
| D33 paced latency                  | Rev7, no Sol round: 3-second pace, a change reaches a healthy page within 3 seconds plus its read. PR 3 test.                                                                                                                                                                                |
| D34 rollback removes the key fence | Rev7, no Sol round: `LIVE_REALTIME_KEY_ID` is set first, read on its own and never unset; rollback unsets only the signing key. PR 2 test.                                                                                                                                                   |

## Left for later

- Presence (C2) on Realtime.
- D4 on the self-hosted SSE route (new ticket).
- A run-time CSP `connect-src` header with a browser proof (new ticket).
- The design's rev7 text (D32 to D34) has no Sol round; each is proved by its named test in the PR, which Sol reviews.
- State and assignee renames reach boards at the next change, re-mint or floor, not at once (main's 30-second digest has no Realtime twin).
