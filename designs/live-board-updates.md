# Live board updates on the hosted site (#1277), rev5

Status: plan for Sol's design check. Written from main `495f467e6` (7 Dec 2026). Revisions 1 to 4 never reached any branch; their Sol findings LB-D1 to LB-D28 are on #1277 and each is answered in [the findings table](#sol-findings-lb-d1-to-lb-d28). This revision starts again from main as it is and from the owner's planning calls of 7 Dec 06:12Z.

## Main as it is

- The hosted site runs the API as a Vercel function (`apps/api/function.ts`) that mounts no live route. The browser's one stream (`apps/web/src/data/live.ts`) gets a bare 404, answers `no-channel`, and every followed page re-reads on the 30-second floor. The header shows freshness, not "Reconnecting".
- The self-hosted server (`apps/api/server.ts`) keeps the SSE stream: `LISTEN ops_astro_live`, `live-follow.ts` re-asks admission before each frame, `live-board.ts` digests what the reader can see. This plan leaves that path as it is.
- Realtime is on main server side only: route B's carriage (`apps/api/model-carriage.ts`, `apps/model-agent/carrier.ts`) and its policies on `realtime.messages` (`migrations/20261013010300_carry_join_policy.sql`). The web app reaches no Supabase host for live updates, and the page CSP has no `connect-src`.
- Every task and conversation change already goes through one row: the triggers in 0035, 0065 and 20261006235000 upsert `public.live_changes (business_id, subject_kind, subject_id)` and update it only `where changed_xid <> pg_current_xact_id()`. The first change to a subject in a transaction writes that row; later changes in the same transaction leave it alone. Inbox items (0043) and priority stages (20261011105055) notify `pg_notify` directly.
- `tests/support/realtime-shim.sql`, `realtime-database.ts` and `realtime-hub.ts` (route B) stand in for Realtime on plain Postgres. The hub asks `ops_carry_may_join` by name.

## Planning calls (06:12Z), as given

1. Messages carry a topic and a revision only, never record content. The page re-reads through the API.
2. Private channels per business and topic, authorised by policies on `realtime.messages`. No page can join another business's or client's channel. Tested with two businesses.
3. Published after the write commits, at most once per commit, never before.
4. `live.ts` stays the one hub: Realtime becomes its hosted transport. Topics, the re-read and the floor stay. The CSP gains the Realtime `connect-src`.
5. Presence (C2) waits.

One change to call 3, raised here as the builder may: **the database publishes, not the API process**. Realtime's database broadcast (`realtime.send`) writes to `realtime.messages` inside the writing transaction, and Realtime delivers it from the write-ahead log, so it goes out only after commit and never for a rolled-back write. An API-side send after commit would need every command to report what it changed (one missed writer leaves a page stale) and a Realtime secret key in the function. The triggers already know every change.

## The shape in one paragraph

A trigger on `live_changes`, plus small triggers beside the inbox, priority and access stores, calls one emitter that sends a content-free broadcast to a handful of private topics for the change's business and scope. A signed-in page asks the API for a short-lived Realtime token naming exactly the topics the API's own admission checks allow it today. The browser holds that token in memory, joins those private channels, and turns each broadcast into the same `changed`, `inbox` or `closed` the SSE stream gives today. A policy on `realtime.messages` admits a join only if the topic is listed in a token this API signed. When Realtime is down or not configured, the hub falls back to the floor exactly as hosted pages do now.

## Topics

All topics are private and start `live:<business>:`. The emitter sends to them; the token lists them; nothing else uses them.

| Topic                       | Sent when                                                                                                                                              | Who the API lists it for                                                                  |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------- |
| `live:<b>:board`            | any task change in `b`                                                                                                                                 | an internal reader holding a business-wide task read (`readScopes(...).business`)         |
| `live:<b>:party:<c>`        | a change to a task whose client is `c` (`uuid_7`), now or before this write                                                                            | an internal reader with a party grant on `c`                                              |
| `live:<b>:map:<m>`          | a change to a ticket on map `m` (`uuid_4`, under `mapTicketCondition`), now or before this write, and any change to map `m`'s own record               | an internal reader whose map grants reach `m` (`REACH`)                                   |
| `live:<b>:task:<t>`         | a change to task `t` or a record naming it                                                                                                             | a reader the task route admits today (task detail), and a holder of a record grant on `t` |
| `live:<b>:conversation:<v>` | a change to conversation `v` or its membership                                                                                                         | a current member, as the conversation route admits today                                  |
| `live:<b>:person:<p>`       | `inbox`: `p`'s inbox changed; `conversation`: a conversation `p` is a current member of changed; `access`: something `p`'s access is read from changed | `p` alone, signed in as themselves                                                        |
| `live:<b>:settings`         | the priority stages changed                                                                                                                            | any internal reader the board admits                                                      |

Page topics map to channel topics in the API, never in the browser: `board` expands to the board, party, map and record-grant topics the reader holds plus their own person and settings topics; `task:<t>` to the task and settings topics; `conversation:<v>` to the conversation topic. A reader restricted to one client never lists, and the policy never admits, a topic for another client or business.

Broadcast payload: `{"r": "<uuid>"}`, one random id per transaction (the revision; upstream `realtime.send` adds its own `id`). It carries no record id beyond the topic name, no count, no transaction id (which would leak write volume across businesses) and no time.

## Publishing (PR 1)

- `public.ops_live_emit(topic text, event text)`: `security definer`, owned by the migration owner, `set search_path = pg_catalog, public`. It returns at once where `to_regnamespace('realtime')` is null (plain Postgres, the self-hosted server). Otherwise it calls `realtime.send(jsonb_build_object('r', <txn id>), event, topic, true)` once per topic and event per transaction: a transaction-local set kept with `set_config('ops.live_sent', ..., true)`, which a rolled-back savepoint restores along with its `realtime.messages` rows.
- Execution: `revoke all ... from public`; then, each inside `if exists (select 1 from pg_roles where rolname = ...)`, revoke from `anon` and `authenticated` and grant to `ops_astro_app` and the other roles that run the publishing triggers today. No role is assumed to exist (LB-D6).
- `live_changes_emit`, an `after insert or update` row trigger on `public.live_changes`. It fires only when a subject's row is first written in a transaction, which gives "once per commit" for free. For a task it reads the task row (security definer) and sends `changed` to board, party, map and task topics. For a conversation it sends to the conversation topic and `conversation` to each current member's person topic (members read at that moment, so a member who has left is not told: LB-D24).
- Scope moves: a row trigger on `public.records` for tasks `when (old.uuid_7, old.uuid_4) is distinct from (new.uuid_7, new.uuid_4)` also sends to the old party and map topics, so their readers re-read and drop the task. A map record's own change (its type included) sends to that map's topic.
- `live_inbox_topics()` and `live_priority_stages()` gain one `perform ops_live_emit(...)` beside their `pg_notify`, to the person topic (`inbox`) and the settings topic.
- `access`: row triggers on `public.grants`, `public.memberships`, `public.actors`, `public.person_logins`, `public.actor_logins`, `public.access_endings` and the session-ending stores (0061, 20261013044500) send `access` to each affected person's topic in every business the row reaches. This is a prompt to re-mint, not the security boundary (see [Losing access](#losing-access)). PR 1 lists every store that `effectiveGrants`, `readScopes` and login resolution read, with a test per store.
- `pg_notify` stays, so the self-hosted SSE path is unchanged.
- Receive policy, inside the same `realtime`-exists guard: `create policy ops_live_receive on realtime.messages for select to authenticated using (extension = 'broadcast' and realtime.topic() like 'live:%' and public.ops_live_may_receive(realtime.topic()))`. `ops_live_may_receive` reads `request.jwt.claims` and is true only when `iss` is `ops-astro-live`, `aud` is `ops-live`, `ops_live.b` is the topic's business and the topic is in `ops_live.t`. No insert policy: browsers never send.

Tests (Postgres suite, `realtime-shim.sql`):

- Two businesses, A and B: one write in A puts messages only on A's topics. A B token never passes `ops_live_may_receive` for an A topic. A party-scoped token for client 1 never passes for client 2's party topic, a task topic outside its list, or the board topic.
- Three updates to one task in one transaction give one message per topic. A rolled-back savepoint gives none. A rolled-back transaction gives none.
- Party move: the old and new party topics both get a message.
- Membership: a member who left gets no `conversation` on their person topic.
- Every message payload's keys are a subset of `{r, id}`.
- Plain Postgres (no `realtime` schema, no `anon`, no `authenticated`): migrations apply and every write still works.
- Each access store: a change sends `access` to that person's topic.
- `realtime-hub.ts` asks the policy through `realtime.messages` under the `authenticated` role with claims set, instead of naming `ops_carry_may_join`, so route B's cases and these share one judge (LB-D7).

About 330 product lines (one migration and test support), 450 test lines. Variant production. Stands alone: with no token yet, nobody can join a `live:` topic, and broadcasts with no subscribers cost nothing.

## The token (PR 2, hardened)

- **Who mints:** the API, on `POST /person/<business>/live/realtime` with body `{"topics": [...]}` (the page topics, 1 to 32, as `topicsOf` checks them today). The route resolves the cookie session as every other route does, then runs today's admission checks in their own transactions: `joinLiveBoard` and `readScopes` (with `REACH` for maps) for `board`, the task route's check for `task:<t>`, the conversation route's for `conversation:<v>`. It signs nothing it has not admitted.
- **What it signs:** an ES256 JWT, header `kid` from `LIVE_REALTIME_KEY_ID`, signed with `LIVE_REALTIME_SIGNING_KEY` (a P-256 private JWK; Bitwarden names only). Claims: `iss: "ops-astro-live"`, `aud: "ops-live"`, `role: "authenticated"`, `sub`: the person id, `iat`, `exp`, and `ops_live: {b, t: [channel topics]}`. No `session_id`, `email`, `amr` or `aal`.
- **Lifetime:** `exp` is the earliest of `iat + 300` seconds and the earliest `expires_at` of the grants that admitted any listed topic. A topic set over 64 channel topics is refused with `too-many`, and the page stays on the floor (a reader with more than about 60 client grants).
- **Answer:** `{token, exp, url, apiKey, topics: {<page topic>: [channel topics]}, refused: [page topics]}`. `url` and `apiKey` are the existing `SUPABASE_REALTIME_URL` and `SUPABASE_PUBLISHABLE_KEY`. Refused page topics get `closed`, as SSE says it today. `Cache-Control: no-store`. The token never goes into a log, trace, error or URL.
- **Where Realtime learns to trust it:** the owner imports the public half of the key into the Supabase project as a **standby** JWT signing key and never rotates to it. Supabase then publishes it in the project's JWKS, and Realtime verifies tokens signed with it.
- **Absent settings:** with either setting unset the route answers a bare 404, which the browser reads as `no-channel`, as it does today.
- **Where the browser holds it:** in one variable inside the transport module. Never in `localStorage`, `sessionStorage`, a cookie, a URL or the console.

What the key can do if it leaks, stated plainly for the director and Nathan: any key in the project JWKS can sign a token for any Postgres role, `service_role` included, and every Supabase service that verifies against the JWKS would accept it. Exposure is like the database URL the function already holds. Its custody is the same as that URL's: Vercel's encrypted settings and Bitwarden, nowhere else. Switch-on step 2 checks that the Data API exposes nothing, so a forged `authenticated` or `anon` token reaches nothing beyond these topics. Our own API refuses the minted token as a bearer: `createSupabaseVerifier` requires GoTrue's issuer and `aud: authenticated`.

Tests:

- Two businesses: a B session asking for an A topic gets it in `refused`, and the signed `t` holds only B topics. A party-scoped reader asking for `board` gets only their party topics.
- A revoked grant, an ended session and a deactivated actor each stop the mint listing that topic, or refuse the call.
- A grant expiring in 60 seconds caps `exp` at that time.
- The minted token presented as a bearer, or as the session cookie, to an API read is refused.
- A planted key marker never appears in logs, errors or the response, the refusal paths included.
- The function composition without the settings answers 404 on the route.
- A malformed key setting stops start-up, naming the setting and never its value (as `model-carriage.ts` does).

About 420 product lines, 500 test lines. Variant **hardened**: the full builder-Sol loop, the race attack, the director read and Nathan's go before it deploys.

## The browser (PR 3)

- `apps/web/src/data/live-realtime.ts`: an `OpenTopics`-shaped transport for `createLiveHub`. It mints for the hub's topic set, opens one `RealtimeClient` (the pinned `@supabase/realtime-js` 2.117.2, already in the lockfile) and joins one private channel per channel topic. `hubOf` picks it when the mint route answers, and keeps SSE when it answers 404 (self-hosted). With both absent, the result is `no-channel` as today.
- Events map to today's names: `changed` on any topic gives that page topic's followers `changed`; `inbox` and `conversation` on the person topic give `board` followers `inbox` and `changed`; `settings` gives every followed topic `changed` (priority ranks feed task detail too: LB-D20); `access` re-mints at once.
- Every `SUBSCRIBED`, the first join and each automatic rejoin alike, tells that channel's followers `changed`. This is today's `resync` on joining, so a broadcast lost while disconnected is caught when the channel rejoins (LB-D1, LB-D3).
- Re-mint every 240 seconds, when the topic set changes, and on `access`. Then `setAuth(token)`, which makes Realtime re-check every joined channel. A channel whose page topic comes back `refused` is left, and its followers hear `closed` (LB-D11's drop is today's `#closed` set).
- Down: a mint refused for the session behaves as today's refusal. A socket that fails to connect, or drops for longer than one rejoin, turns the floor on and leaves `downSince` null. The header then reads as hosted pages read today, and the floor re-reads every 30 seconds.
- CSP: `connect-src 'self'` plus the origins the web fetches today (the API and the sign-in provider) and the Realtime `wss://` origin. All come from the build's existing settings, written into `index.html` at build time. With no Realtime origin configured, the directive matches today's reach. A test walks every fetch site in `apps/web/src` and checks its origin is listed.

Tests (vitest, a fake Phoenix server, entered through main's `hubOf`, so the red is behavioural, not a missing import: LB-D15):

- Two tabs, one per business: a broadcast on A's topic reaches tab A only. A token for B listing an A topic is refused by the fake server's policy check, which is the same function.
- A tab whose grant is revoked: after `access`, the re-mint drops the topic and the tab hears `closed`, and later broadcasts on that topic reach it no more.
- Socket refused: the floor re-reads at 30 seconds and the header says what it says today (the same assertions as today's `no-channel` case).
- A rejoin after a dropped socket re-reads each followed page once.
- The token is never written to storage or the console.

About 450 product lines, 450 test lines. Variant production.

## Losing access

When access goes, the API stops listing the topic at the next mint, and Realtime re-checks on every `setAuth`. An honest page re-mints within seconds of the `access` broadcast, and at worst within 240 seconds. A tampered page that keeps an old token is cut off by Realtime when that token expires: at most 300 seconds, or the grant's own expiry if sooner. Until then it can hear only `{r}` on topics it was admitted to, and every re-read is refused by the API. That is the whole residual. The SSE stream re-asks before every frame; Realtime caches a join until the token changes or expires (Supabase's own documented behaviour), so an exact fence would need per-person publishing that computes who can read each task in SQL, a second copy of the read rules. Recommendation: accept the 300-second content-free residual. That is the director's call.

## Order, review and switch-on

1. PR 1 and PR 2 are built side by side, each from main. PR 3 starts from main once PR 2 lands, because it uses PR 2's answer type in `packages/core-wire`. No stacks.
2. Each PR is labelled `## Held` and `BLOCKED director-read` (data separation). PR 2 also runs the race attack and the full loop.
3. Trial on the M5 test copy (hosted-like: the function composition, the test database with the Realtime image, two test businesses). Needs disk at 12G free or more. If it is short, `ASK OA-Orchestrator`.
4. Switch-on, all production steps, none by a lane:
   1. **Nathan (owner step):** make the P-256 key, save it in Bitwarden, import its public half as a **standby** signing key in the Supabase project, and set `LIVE_REALTIME_SIGNING_KEY` and `LIVE_REALTIME_KEY_ID` in Vercel production.
   2. **Nathan, with the director reading out:** in Supabase, confirm Realtime "Allow public access" is off (route B already uses private channels only), the spend cap is on, and the Data API exposes no table to `anon` or `authenticated`.
   3. **Deploy on Nathan's go** (PR 2 is hardened): migrations go out with the release as usual, and the web build carries the Realtime origin for the CSP.
   4. **Director, after deploy:** two tabs, a task changed in one shows in the other within a few seconds. A second test login in another business sees nothing. Signed-out probes only; no agent enters Nathan's sign-in.
   5. **Rollback:** unset the two settings. The route answers 404 and pages fall back to the floor.

## Cost and ceilings (LB-D10, LB-D25)

- Realtime on Supabase Pro includes 500 peak connections and 5 million messages a month. One socket per tab (channels share it): a team of about 10 with three tabs each is about 30 connections. Messages: about 2,000 writes a day × up to 4 topics × about 3 listeners is about 0.7 million a month.
- Vercel: one mint per tab every 4 minutes (15 an hour), replacing the 30-second floor's 120 re-reads an hour per followed page. Calls fall.
- Ceilings: the Supabase spend cap (switch-on 2.2) turns overage into refusal rather than a bill. The floor carries pages if Realtime refuses. Spend 0.
- Flooding: the publishable key and the Realtime host reach only signed-in pages through the mint answer, never the static bundle (the CSP names the host, not the key). With public access off, an outsider holding nothing can open a socket but join nothing. A signed-in insider could still use up connections, as they could already exhaust route B's. Named residual.

## Sol findings LB-D1 to LB-D28

| Finding                                  | Status in rev5                                                                                                                                                              |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1 lost Team update                      | Closed: every `SUBSCRIBED` re-reads, and the Team chip follows `board`, whose person topic carries `conversation`. PR 3 test.                                               |
| D2 commit de-duplication                 | Closed: `live_changes` writes once per subject per transaction, plus the emitter's transaction-local set. PR 1 test.                                                        |
| D3 reconnect observation                 | Closed: realtime-js's `subscribe` callback hears every `SUBSCRIBED`; the fake Phoenix test drops and rejoins. Route B's `Line` is not used.                                 |
| D4 admission after wait                  | Out of scope here: on the self-hosted SSE route only, which this plan leaves unchanged. The hosted path has no route wait. Ticketed separately.                             |
| D5 delivery fence                        | Residual named in [Losing access](#losing-access): at most 300 s, content-free, and capped at grant expiry. For the director's read.                                        |
| D6 emitter authority                     | Closed: definer, owner, revokes and grants, each role guarded by existence. Plain-Postgres test.                                                                            |
| D7 proof hub                             | Closed: the hub asks the policy through `realtime.messages`; payload assertions allow upstream's `id`.                                                                      |
| D8 invocation deadline                   | No longer applies: no held Vercel stream.                                                                                                                                   |
| D9 live health                           | No longer applies: health stays on `pg_notify` in the self-hosted server; the function has no listener.                                                                     |
| D10 spend bound                          | Answered in [Cost and ceilings](#cost-and-ceilings-lb-d10-lb-d25): Realtime within Pro, Vercel calls fall, spend cap is a switch-on step.                                   |
| D11 read-refusal feedback                | Closed: the mint's `refused` list gives `closed`, and the hub's `#closed` set drops the topic.                                                                              |
| D12, D13 cookie trade, registration      | No longer apply: the cookie and its trade are unchanged.                                                                                                                    |
| D14 cross-client board timing            | Closed: party, map and record scopes. A client-scoped reader holds no business-wide topic. PR 1 and PR 2 tests.                                                             |
| D15 behavioural red                      | Closed: tests enter through `hubOf`; on main the hosted join gives `no-channel`, so "reaches tab A" fails for a behavioural reason.                                         |
| D16, D17 GoTrue token exposure           | No longer apply: the GoTrue token never leaves the HttpOnly cookie. The minted token is refused by the API (PR 2 test).                                                     |
| D18 carriage reach                       | Closed: the minted token has no GoTrue `session_id`, so `ops_carry_may_join`'s `session_refusal` refuses it. PR 2 test.                                                     |
| D19 multi-label de-duplication           | No longer applies: the browser does not de-duplicate across topics; each channel event tells its own page topic's followers.                                                |
| D20 priority reach                       | Closed: the settings topic is listed with every board and task page topic.                                                                                                  |
| D21 rotation lock                        | No longer applies: no keys or epochs are rotated in the database.                                                                                                           |
| D22 incomplete access changes            | Closed for honest pages (each store sends `access`; scope moves publish old and new). The tampered-page residual is D5's. PR 1 store-by-store tests.                        |
| D23 first epoch                          | No longer applies: no epochs.                                                                                                                                               |
| D24 departed conversation                | Closed: person topics are fanned out to current members at the moment of the change.                                                                                        |
| D25 anonymous carriage denial            | Mostly closed: public access off, and the key is handed to signed-in pages only. Insider residual named.                                                                    |
| D26 proof baselines                      | Closed: each test names a red that main shows (`no-channel`, no message in `realtime.messages`, a route 404).                                                               |
| D27 mint transaction                     | No longer applies: the mint signs what today's admission checks answered, each in its own transaction. Staleness is bounded by `exp`, with no rotation to race.             |
| D28 same-transaction retired publication | No longer applies: no retired keys. A transaction that changes a task and then revokes its reader publishes on topics the reader holds until `exp`, which is D5's residual. |

## Left for later

- Presence (C2) on Realtime.
- D4 on the self-hosted SSE route (new ticket).
- State and assignee renames reach boards on the next change or the floor, not at once (main's 30-second digest has no Realtime twin).
