# The web application, locally

<!-- SPDX-License-Identifier: AGPL-3.0-only -->

The staff application: sign in, the projects board, one task page. It is a Vite
dev server on `127.0.0.1:5190` that proxies `/api` to the API on
`127.0.0.1:8790`, so the browser only ever makes same-origin requests.
`OperationsClient` takes an `origin`, empty for same-origin, and posts under
`PREFIX.person` from `core-wire/src/surface.ts`. `App` takes it as `apiOrigin`, which
`main.tsx` sets empty: the build bakes no address, so one build serves every
environment. The identity service's address is the API's own `GOTRUE_URL`,
which `main.tsx` reads from `GET /api/sign-in` before the first render (G3).

## Start it

```
export PATH=<toolchain>/node-v24.24.0-darwin-arm64/bin:$PATH
pnpm install
scripts/local/web-up.sh
```

`WEB_PORT` and `API_ORIGIN` override the two addresses. The port
is strict: if 5190 is taken the script fails rather than moving, because
evidence with the wrong address in it is worse than no evidence.

This script starts none of the database, the identity service or the API.
Start those first ([README.md](README.md#start-it)). Until they are up the board
reports the API as unavailable, which is the intended reading.

## Sign in

Email and password go to GoTrue's own `/token?grant_type=password`. The
application never mints or inspects a token. It hands it to `POST /api/session`,
which keeps it as an `HttpOnly` cookie no script reads (S0-6c, `API.md`, "Who
is calling"). The built page's content policy runs only this origin's scripts.
The page asks for an email and a password only (#1999). It shows no business
field, hint, list or chooser at any step, and names no business before the
person lands. With the provider's token, it asks `POST /api/session/business`
(PR 1, #2717) which business the login belongs to. The server answers the
login's one business, or that the login needs its code first, or one refusal.
That refusal covers a login in no business, a login in two, and one its
business no longer admits. The page then trades the token for the cookie and
reads `session.person` in that business, then `session.portal`, the face the
session is drawn in. Only admitted reads land. A teammate lands as before; a
client's login lands on its own brand voice questionnaire in the client's
frame (its name and Sign out, no rail, tabs, switch, search, timer or dock).
Only that page and the public pages (the legal pages, the installation's legal
pages and enrolment) open for it; every other address draws the shared refusal
and reads nothing (`client-frame.tsx`, `clientFrameAt` in `route-views.tsx`). The face is kept
with the session; a session kept without it, from before the mark, is dropped
when the tab loads. Every
refusal before landing shows GoTrue's words for a wrong password, "Invalid
login credentials", whatever the cause and whatever the provider said
(`session/sign-in-steps.ts`).

**A login with an authenticator app gives its code before anything opens
(C59).** When the business step answers `code`, the page asks for the
six-digit code (`autocomplete="one-time-code"`). The code goes to
`POST /api/session/factor`. Its upgraded token, the same provider session, is
asked the business again before anything opens. A wrong code shows the
server's words and asks again.

**One attempt, one owner.** Each submit is one attempt. A second submit, or a
second Continue while a code is checked, does nothing. An answer that arrives
for an attempt the page has left opens nothing. Cancel, leaving the page
(`pagehide` or unmount) and every refusal hand what the attempt holds to its
cleanup (`session/sign-in-cleanup.ts`), which outlives the page:
`/api/session/abandon` with its token, and once it has a cookie, the account
sign-out and the cookie's end. A cleanup the API does not answer is sent again
after 2, 8 and 30 seconds. A page destroyed before its requests leave can
leave a provisional session. It lapses with its token's hour, and its cookie
admits nothing after that. The proofs are `tests/web/sign-in-*.test.tsx`
over the real API (`sign-in-page-world.tsx`).

The privacy policy link on the page opens the installation's own documents
at `/legal/<document>/`. They are read from `/api/public/legal/<document>`,
which answers from the business that operates the installation and no other.

A failed sign-in marks the password field `aria-invalid`, points at the
message with `aria-describedby` (`signin-password-error`, from `FieldError`),
and announces it in a `role="alert"` region (`apps/web/src/screens/SignIn.tsx`).
When the provider refused the password, the page also reports the email, never
the password, to `/api/session/refused` (#1452). It does not wait for an answer,
and the page reads the same whether or not the report arrives.

The synthetic credentials live in the gitignored `.local/synthetic-users.json`,
which `auth:seed` writes.

### Signing out

The person menu (C23) is the circle at the far right of the app strip, on both
faces: it shows who is signed in (their name from `session.person`, the email
until that answers), a link to `/settings` and Sign out
(`packages/ui/src/surfaces/PersonMenu.tsx`). Sign out forgets the session in
the tab first, so a server that never answers cannot keep anyone signed in,
then gives the mounted questionnaire's pending and previously failed saves up to two seconds on that session's
own client. It sends `session.end` next, waiting up to another two seconds, then
ends the named account session and cookie through the existing sign-out routes.
An empty save queue adds no wait. The signed-out page appears before these calls.
The page holds no token and reads no cookie.

Questionnaire drafts carry the tab's session generation and client id inside
the business key. A different person or ended session cannot restore them;
legacy unstamped drafts are ignored. When storage refuses a write, the newest
answer remains in memory for that page and Try again sends it. Its message says
that the answer remains on this page. When the questionnaire is mounted and
writable, sign-out also attempts its own client's newest held answers whose
earlier saves failed, once, even when they have no pending timer. This uses
memory when tab storage is missing or blocked. Drafts restored from tab storage
are sent under the open questionnaire version, as with Try again. Leaving the
questionnaire unregisters its saves; sign-out on another screen clears those
drafts without sending them. Once the drain deadline passes, unsent values are
cancelled. A request already sent may still finish under the server's existing
authority checks, but its late reply cannot change a later session's drafts.

**The pages before sign-in stand alone (#4117).** Signed out, the invitation page
(`/enrol/`), the first-password page (`/password/`) and `/forgot-password/` are
drawn as sign-in is: the brand mark, the page, the legal links and the build
stamp, with no menu, search or timer (`screens/signed-out-frame.tsx`, chosen in
`app-content.tsx`). A signed-in person sees them in their own frame. The legal
pages keep the team's frame.

### When the session ends

A local access token lives for one hour. The API refuses a bearer it will not
act on with HTTP 401 and one of two codes (`docs/local/API.md`). A missing, a
forged, an unsigned and a subject-less bearer all answer `AUTH_UNKNOWN_LOGIN`,
because telling them apart tells an unauthenticated caller which guess was
closer. A bearer whose signature verifies against this deployment's own secret
and whose `exp` has passed answers `AUTH_SESSION_EXPIRED` instead. That one is
not a guess. Whoever sent it held a credential this server issued a session
for, so telling them the session ran out gives away nothing they could not
already prove, and it sends them to sign in again.

To the screen, both codes mean the session has ended. The client
(`operations/client.ts`) is the one place that recognises them, for a read and a
mutation alike. It raises `onSessionEnded` with the refusal the server sent. On
that signal the application drops the session, remembers the address the person
was on, and goes to `/sign-in`. There a notice (`role="status"`,
`data-reason="session-ended"`) says the session ended, quotes the server's own
code so the person can repeat it, says that anything unsaved was not saved, and
names no business. Signing in again returns to the remembered address, so a task page stays
a task page. With nothing remembered it goes to `/projects/`.

**Ended access is the third way a session ends (C58).** Ending a person's access
deactivates their login and ends their memberships, but their bearer still
verifies until its hour is up, so the API answers their next call 403
`AUTH_ACCESS_ENDED` (#641). That code is only ever an ended login's: a login
that was never a member still gets `AUTH_NO_MEMBERSHIP`, a denial to draw (the
browser's N2 row). So two rules end the session. The notice
for `AUTH_ACCESS_ENDED` says in plain words that access has ended and whom to
ask, prints no code and doesn't say to sign in again (#4118). Every ending's
notice carries its code in `data-code`. The
client ends it on exactly 403 with `AUTH_ACCESS_ENDED`, on its first answer too,
so a reload signs the person out as the open tab does. Standing can also go with no ending written (a last share revoked or
expired), answered 403 `AUTH_NO_MEMBERSHIP`. So each client also remembers
whether its bearer has had an answer only a member gets: a success (a live
call's counts as a read's), or a refusal decided past login resolution such as
`SCOPE_NOT_GRANTED` (a 401 or a door refusal proves nothing). A bearer that has
ends its session on `AUTH_NO_MEMBERSHIP` too; a fresh client's first one is
still a denial to draw. A person who signs out in the tab
lands on `/sign-in` with a notice of its own (`data-reason="signed-out"`) saying
that any edit they had not saved was not saved. In every ending the draft lived
only in the screen's state, so it goes with the screen: no browser storage holds
record content for a signed-out tab (`C58 no draft after session end`). ND1 to
ND3 in `tests/browser/cases-c58-no-draft.mjs` show it in a real browser against
the real API, reading IndexedDB, Cache Storage and every cookie as well.

**A refused live join or presence call ends it too.** The live channel
(`#live` in `operations/client.ts`) hears a refusal through the same `#heard` as
a read, so a join or a presence call refused for an expired session or ended
access ends the session as a refused read does, with the same notice.
`tests/surfaces/live-join-and-presence-refusals-end-session.test.ts` holds it.

**The refusal belongs to the session that made the request.** A client keeps the
bearer it was built with, so a call can be answered after that bearer has
stopped being anybody's session. Two reads leave together, the first 401 sends
the person to sign-in, they sign in, and the second answer arrives afterwards.
The notification carries the session the client was built with, and the
application clears and navigates only if that session is still the one in hand.
A late refusal of an old token cannot sign a person out of the session that
replaced it.

**An address is remembered with the business it meant.** A task key is
business-local. The business is the `/api/b/<key>` prefix, not part of
`/task/<key>`, so the same address names a different record in each business.
The interruption keeps the business key beside the address. Sign-in reopens
the held address only when the new session is in the same business. A sign-in
that the server places in another business is not refused. It goes to that
business's board with a notice (`role="status"`, `data-notice="other-business"`) naming the business the
held address belonged to. The token is never kept; the business key is the word
in the URL prefix and the word in the top bar.

The address and its business are kept in `sessionStorage` under
`ops-astro.return-to`, beside the session itself and under the same rule: never
`localStorage`, gone when the tab is, and spent the moment it is used. Signing
out clears it too, so an ordinary sign-in is never redirected by an interruption
somebody already answered.

**A change of owner shows nothing of the last one.** A business switch, another
person in the tab or another assistant conversation is a new owner. The search
palette's answer, the new-task draft and its pending attempt, the preferences
in Settings, the allowance line, a dock grip's unfinished width and a read's
held answer and freshness each belong to the owner they were read or typed for.
The moment the owner changes they are hidden, before the new owner's read
answers, and nothing of the old owner is sent under the new one: a preference
saved while the new read is pending merges into the new reader's values only
(`use-read.ts`, `search.tsx`, `CreateTask.tsx`, `settings/you.tsx`,
`allowance-line.tsx`, `use-layout.ts`, `freshness.tsx`).

All browser storage is read and written through `jsonSlot` in
`apps/web/src/session/token.ts`. The screens get their storage from
`tabStorage()` in the same file. A tab with blocked site data draws the screens
with nothing remembered rather than failing.

A session kept before the session cookie (S0-6c) also held its bearer. On
reload `SessionStore` takes only the fields a session has now and writes them
back over the old copy, so that bearer is gone from `sessionStorage` and from
memory (`tests/web/pre-cookie-bearer-and-factor-check-cancel.test.tsx`).

Nothing in the web calls for a refresh token, inspects a token or decodes one.
The server decides the hour, and the browser finds out only by being refused. `tests/surfaces/session-ended.test.tsx` holds the three rules, and
SX1 to SX3 in `tests/browser/cases-session-expiry.mjs` show them in a real
browser.

### The money step-up and the authenticator app

A money write refused `STEP_UP_REQUIRED` (C59) opens one prompt where the
write was made: the planning cap and the top-up at a budget stop
(`views/step-up-prompt.tsx`, `records/use-money-command.ts`). A team member's
refusal names nothing and asks for the six-digit code from the authenticator
app; a good code is checked on the person's own account route, its token
traded for a new cookie, the tab moved to it and the old cookie cleared
(`session/step-up.ts`). It is the same provider session, so nothing is signed
out. A client's refusal names `sign_in`, and the prompt asks for their
password instead (`type="password"`, `autocomplete="current-password"`). A
good password is a new provider session: GoTrue's password grant, its token
traded for a new cookie, the tab moved to it, then the old sign-in signed out
at the API, the provider and its cookie (`session/sign-in-again.ts`). Either
way the refused write goes once more, on the client built for the new
sign-in, and only while the session that asked is still the one in hand; a
password sign-in the tab does not keep (the session ended, or the API refused
the trade) is signed out at GoTrue with its own token, and sends nothing. A
wrong code shows the server's words and a wrong password GoTrue's, and
neither sends the write. The password leaves the field as it is sent and is
kept nowhere.

Settings ▸ General's authenticator panel (`screens/settings/authenticator.tsx`
and `authenticator-change.tsx`) sets the app up, or removes it with the
current code from it (`account/factor/remove`); a removal says the other
sessions were signed out and offers set-up again. A set-up cancelled or
left still lands at the server, where an enrol replaces the unverified factor,
so Start waits (`Cancelling…`) until it has, and the next enrol from any panel
is sent only after the last one lands: a late answer cannot replace the key on
screen. A set-up refused
`FACTOR_ALREADY_ENROLLED` opens that removal. One refused
`FRESH_SIGN_IN_REQUIRED` asks for the password, signs in again the same way,
and starts the set-up again once the new sign-in's client is in hand.

A team member whose own login has no verified second factor sees one line above
every staff page, "Protect your login: set up two-factor sign-in", with a button
that opens this panel (`two-factor-bar.tsx`). `preference.read` says it, to staff
alone, in the read the page opening already shares. The line goes when the
set-up is done, as the tab then asks with its new sign-in. Its cross puts it
away for that calendar day, as the preference `twoFactor.putAwayOn`; it is back
the next day. Behind a reset of the login's second step it has no cross, and an
earlier putting-away does not count, until a new one stands. It is a reminder: it
stops nobody from working, and a client never sees it.

`tests/web/two-factor-bar.test.tsx`,
`tests/web/money-step-up.test.tsx`, `money-sign-in-again.test.tsx`,
`authenticator-enrol.test.tsx` and `authenticator-change.test.tsx` hold them.

## Addresses

| Address                | What it draws                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/sign-in`             | Email and password, then the six-digit code where one is set up; the privacy link on every step                                                                                                                                                                                                                                                                                                                                                                                             |
| `/projects/`           | Board tab: `task.board` for the unboarded tasks (`board: null`), and the create form. Work log tab (`#worklog`): `task.ledger` in the reader's zone, every day loaded read again as one window every 30 s while shown, on being shown again and on coming back online, and a refusal or outage on any page withdraws every drawn day; its search words live in the address as `?q=` (L-01); its section tip (MP-9-1) reads `preference.read` and dismisses through `preference.dismiss_tip` |
| `/task/:key`           | `task.read`: state buttons, the assignee select, title and due date, comments, history, revision                                                                                                                                                                                                                                                                                                                                                                                            |
| `/task/`               | No task named: says so and offers the board (MP-4-1), and reads nothing                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `/settings`            | Settings General: You and Notifications (the person's own preferences) and This business (the two operation-classified settings, from `settings.read` and `session.capabilities`)                                                                                                                                                                                                                                                                                                           |
| `/inbox/`              | The Notifications list in full-page form (MP-7-3): `inbox.read` and `inbox.count` drawn by the kit's `InboxPage`, one list and one owed count, grouped by the client each entry names; a live re-read keeps the list and its chosen tab drawn                                                                                                                                                                                                                                               |
| `/agent/:conversation` | `conversation.read` by the id the address carries: the transcript while the body lives, only the wrap-up after it purges (C36); a started drawer tab links here                                                                                                                                                                                                                                                                                                                             |
| `/connections/`        | Connections & signal (MP-14-7a): `connection.fleet` draws the banner, tiles, facets and connector table; a broken row's Repair sends `connector.repair`, one attempt per connection and revision; facets, sort, expansion and paging send nothing; sections 006 to 008 (MP-14-8) draw `connection.signal`, read apart: grants, tripwires and the latest night round                                                                                                                         |

`/task/:key` is a real address. A hard reload lands on it because the dev server
falls back to `index.html`, and everything on the page is reread from the API.

The dock's tabs are `PANELS` in `apps/web/src/panels.ts`, drawn in the rail's
declared order: Agent (the assistant drawer, MP-7-11), Notifications (the inbox at `/inbox/`), Team (`/team`),
Clients (`/clients/`, a made-up client book under the mock mark until client
records land; at `/clients/?client=<id>`, the door an inbox group head opens by
the gesture law, it marks that client above the book from `client.list`) and Settings (`/settings`). Each tab opens its own panel: Settings opens the
Settings panel beside the page rather than navigating (MP-3-1). Agent has no
address of its own: like the task panel it is drawn by the dock itself
(`apps/web/src/dock/agent-dock.ts`), carries the page's standing scope only,
and its door goes to the board. A door that asks for it, and Back and Forward through the dock's
history, open it like any registered panel; only the open set restored from
storage after a reload does not bring it back. The dock's head names and closes it, over the
drawer's model picker and Page; the drawer draws no head of its own. A plain press shows one panel, shift adds one, each X
closes only its own, Close all closes every one, and Escape closes the last
opened unless a field, menu or editor took the key
(`apps/web/src/dock/open-set.ts`). An open tab is announced as "Close
Settings" (`aria-expanded="true"`, `Dock` in `packages/ui/src/surfaces/Dock.tsx`).
Each panel draws the screen of the view it is on, and its door opens that
view's own address, or its board's. The open set is kept in the tab's session
storage per business, names the person it was written for, never holds the
sign-in, and is removed when the tab leaves the business (a switch or sign-out).

The task page's header (`screens/task/Header.tsx`, MP-4-1) is the crumb
("Projects →", the board `task.read` names, the task's category by its label
when it has one, the key, the state), Copy link,
the title and the run line. Copy link copies this origin plus `/task/<key>`,
shows its tick for 1.2 s only after the clipboard said yes, and says so in
words, with the address, when it said no or there is no clipboard. The run
line counts the attempts on the task's proposals: `Attempt N · running`
while one is reserved or dispatched, "Every run on this task has finished."
once all have ended, and "No agent has run this task. It is a person's work
so far." with none (TP-07). An id `task.read`
refuses `NOT_FOUND` is said as "No task is filed under" that id, quoted as
typed, with the refusal and a link to the board (`screens/task/Absent.tsx`);
any other refusal is the denied state. Neither draws another task. The title
is set in the display style, the crumb's door in data ink and its key, like
the subtasks count, as an eyebrow. The look (`tests/visual/look/task-page.ts`)
holds the header, the Team side's steps, the description on the page and in
the dock panel, and the conversation's head to the mockup at 1480, 900 and
390 in both themes.

Below it, the facts block (`screens/task/Facts.tsx`, MP-4-2): the strip
(whose move, derived: absent once complete, Review at a pending gate, Agent
under a live lease, Team otherwise; the rank as `#N` or "not ranked"; the Ad
hoc and Client access marks), the calc line, and the ten-field band
(Assignee, Client, Due date, Estimate, Project, Category, Stage, Status, Page
link, Handling) in a frame of 5, 2 and 1 columns. An empty value reads "not
set" and an empty Page link "nothing yet"; the page link reads as words, the
estimate as the panel's words, the stage and the category by their labels
(a value off either list as stored), and Client says "On file" until the
client model names it. Every mark here is inert: no tab stop, role or handler, and the
default cursor. The ticks that change them are the dock panel's:
`HandlingTicks` (`screens/task/Ticks.tsx`, MP-4-10), which the dock task
panel (MP-4-8) mounts. Each is a checkbox a person can tab to, turned by a
press, Space or Enter, through `task.set_adhoc` or `task.share_with_client`
and `task.revoke_client_share` at the task's revision; a success rereads
the task and a refusal is quoted with the tick left as the server has it.

Below the facts, the Team and Agent perspectives (`screens/task/Perspectives.tsx`,
MP-4-3): Team holds the lifecycle, assignee, details, subtasks, time, comments
and history; Agent holds the proposals and their gates. The panes are hidden,
never unmounted, so a draft survives a switch, and the side showing is held
above the read so a write's reread keeps it. `perspectiveCounts` is the one
counting rule for the page and the dock task panel: Team counts unfinished live
subtasks, Agent counts open gates (the live version's pending gate), else one
for unshipped staged output; zero draws no badge. Staged output is not on the
read yet. The subtask list (`screens/task/Subtasks.tsx`, MP-4-4) is the read's
`steps`: Enter adds one, a tick completes or reopens it, and finished and
archived steps fold under "Show finished", which is the person's own
`subtasks.showFinished` preference (`screens/task/show-finished.ts`, CS-4.27),
read once and saved on each change; a click before the store answers stands
and is saved then, and the task page holds the fold above its read, so a
reread keeps it as the person left it. A step whose gate waits
(`awaitingApproval`) has no tick: an eye and the note "Waiting on a gate",
which drops to its own line at 640px and below. The doors ("Open
this task in the panel", "Add the first one in the task panel", "Log time in
the task panel", "Start the timer in the task panel", and the conversation's
"Reply in the task panel") call the screen's `onOpenPanel`, the reply door with
the conversation tab showing; with none given they are drawn disabled.
The time section (`screens/task/Time.tsx`, MP-4-6) draws a burn bar of the
logged total against the estimate, full at the estimate and danger past it;
with no estimate it draws none. Both figures count the task and the subtasks
the reader may read under it (`time.rollup`), as the board does. Its entries are the reader's own, and each
names the signed-in person: the name `usePersonName` read (C23), provided by
the application as `SignedInName` (`app-state.ts`), never a fixed name; none
until the server names the person.

History (`History.tsx`, MP-4-16) is the transitions on the task's own address
from `task.read`, which sends no comments, notes or time (U116). Its head reads
the latest change as how long ago, who and what; what names the fields the
change set ("Due date and priority changed") where its event recorded them,
and the command's words otherwise, both from `history-words.ts` in core-wire.
The page shows the whole trail open, and with no change says "Nothing has
changed on this one yet."; the panel draws no history until something has
changed. Who is the person's name for current staff, "AI agent" for an agent,
"The system" for a worker, and "Someone" for anyone else. The dock task panel
folds the trail behind "Show all N changes" and "Hide the trail", and whether
it shows is the person's own `history.showTrail` preference (`useShowTrail`,
kept by `screens/task/saved-flag.ts` as show finished is), read above the
panel's task read so a reread keeps it.

The Notifications tab carries INB-1's owed figure from the first frame on every
agency screen (MP-7-3 bell count at load): `inbox.count`, read in the frame's
load and again on the `board` topic, with no badge at zero and none when the
count is refused or fails (`apps/web/src/data/dock-counts.ts`, handed to the
tab's count chip by `useDockShell` in `apps/web/src/dock/dock-props.tsx`).
A count or the frame's keys read the server refused is not asked again for
that owner (one session client: business, person, session), whichever face is
open, and draws no figure however late the refusal lands; a new owner asks
again (#2617, `apps/web/src/data/refused-reads.ts`).
The dock's Projects tab (`todos` in `PANELS`) opens the reader's own to-dos
(MP-7-1, `screens/todos/Todos.tsx`) in its panel, whose door is `/todos`. The
to-dos list reads `task.todos`: each row's name opens the task in the dock's
Task panel beside its page door, its tick sends
`task.complete` at the row's revision, and its due reads as Overdue, Today,
Tomorrow, This week or Later on the business day (`todo-list.ts`, one today,
overdue included, for the words and the today scope). Typed tokens scope it by
name, `tag:` and `due:today`, read back on the "Reading this as" line; a
comment count scopes it to that task; the sort (due, task, priority with P1
first) lasts the session until the preference store holds it (MP-2-11a). The
priority cell yields under a 380px list (a container rule in
`styles/6-slice.css`). A scope switch (MP-7-2, `TodoScopeSwitch.tsx`,
`todo-scope.ts`) replaces the list with a teammate's (picked from
`person.list`) or a client's (`task.todos` with `person` or `client`; the
server filters), a client's waiting comments (that answer's tasks with
messages owed, counted from the same rows) or a client's route family; each
choice replaces the last and a new scope mounts a new read, so no row of the
last is drawn. A door opens the panel already scoped through its `scope` prop.
The clients are made-up behind `ClientSource` and drawn under the shared mock
label until family B's client list (C32); a route family does not yet narrow
the list (tasks carry no route family on this base).

The dock task panel (`screens/task/Panel.tsx`, MP-4-8) is where a task is
changed beside its page. A page door opens it (`useTaskPanel` in
`screens/task/panel-host.ts`, held by `App`) and the dock draws it as its
`task` panel (`apps/web/src/dock/task-dock.ts`): the Task tab shows while a
task or a draft is open, the dock's head names the panel and its door is the
task's page, and it takes its place in the rank, the seated track, Escape's
order and the phone's one panel. The dock's close, Close all and Escape close
it through its own close (the timer's stop, focus back on its door), run in a
layout effect so a running timer is logged once before the panel unmounts, and
its own close takes it out of the dock. A link inside it is followed, never a walk
of the dock. Storage and the dock's history never reopen it.
Its place is the dock's geometry (`dock/geometry.ts`, MP-3-2), which is the
seat line (T-D19): it seats only when every open panel at the width asked for
fits beside the 836px content floor (`n × per ≤ vw − rail − 40 − 836`, from
1440, `rail` the nav rail as the person left it), else it floats at that
width, never under 380; below 1280 it is the sheet and at 900 and under the
phone strip.
It reads the task through `task.read` as the page does and draws the same
facts, rank, calc line and Team and Agent counts; the live Ad hoc and Client
access ticks; the description on Team and the agent brief on Agent as
editable fields; the subtasks and time without their doors; the conversation
on the tab the reply door named; and the folded trail. The Agent tab says it
is not connected until the assistant is. Its head names the task, links to
its page and opens a new-task draft (MP-4-13, `screens/task/DraftPanel.tsx`)
in the same panel: name, due, estimate, category, the owner the page named,
tags, subtasks, time spent and a note, kept in this browser under the business
and the person until Create or Cancel (X and Escape keep it). The Projects
(to-dos) panel's head New opens a draft filed from the page (DP-02); the rail
keeps the registry's doors, and the Task tab shows only while the panel holds
something. Any `[data-new-task]` control opens one prefilled from the door
(`screens/task/task-prefill.ts`: category from the door, its board or Admin,
the category's usual estimate, due in 7 days or 3 when urgent, client and
owner only when named), with one sentence saying what was guessed. Create
sends `task.create`, then the client from the page's scope (none from the
panel yet: the task's client is not on the wire), the category, the owner,
the note, the tags, the subtasks and the time, each by its own command
(`screens/task/draft-parts.ts`); a part refused after the task exists is named,
never retried as a second task. The task open in the panel is kept in the
tab's storage under its owner and opens again after a reload. Closing the panel, or opening another task or
a draft, while the reader's timer runs on the task stops it through
`time.stop`, also when the panel closes before its reread lands or while a
reread has failed: the panel holds the running timer's stop and its unsent
comment above its read. The draft's fields are read-only while Create is out;
a dock close refused then remounts the draft, which waits for that Create's
answer. On the task page, a subtask add or a time log that answers late
clears only the words it sent, and the subtask box's words and an open
comment edit's words are held above the page's read, so a live reread keeps
them. The name is
edited in place in the head (Enter saves, Escape leaves it), and the field
grid (`screens/task/PanelFields.tsx`) sets the assignee (a person from
`person.list`, or Unassigned) through `task.assign` and the due date through
`task.update`, each at the revision the panel read. The due date is chosen in
`screens/task/DatePicker.tsx`: a Monday-first month, months back and forward
and arrow keys that move without choosing, Enter or a click to choose, and
Today, In a week and In two weeks counted on the business clock
(`screens/task/due-dates.ts`, the clock the task screens date by). A write in
the panel counts a change, and the page and the panel each read the task
again on the new count, so the page shows it without a reload. Escape closes
the panel unless it began in a field, select or text box, or in the date
picker, which closes itself; Close returns focus to the door that opened it.
Its ids carry a `panel-` prefix, so none repeats the page's. The page link
(`screens/task/PageLink.tsx`, MP-4-12) reads the task's `pageLink`: Link here
(Relink once linked) sends the address being read, path and hash, through
`task.update`; a link inside the product is drawn as a door, with the head's
go-to beside Open its page, and any other stored value as words with no
go-to. The grid also sets the estimate (`task.update`, 15m to 2d), the stage
(`task.set_stage`, from the task stage list `TASK_STAGES` the board reads; a
stored value off the list stays as itself) and Assign to AI
(`screens/task/AssignToAI.tsx`, the viewer's own agents that reach the task).
The Project select (`screens/task/ProjectField.tsx`) offers None and the
projects `task.board` answers for the Projects board, never the task itself,
marks the task's board by the crumb's id (a board that is not a
project stays as itself; one the reader may not open is drawn as that and
cannot be chosen) and moves the task through `task.move`. The Status select
(`screens/task/StatusField.tsx`, CS-4.18), on the panel and on the task page,
offers the states `task.read` sends in the workflow's order (a state off the
list stays as itself) and sends `task.set_state`; Complete is `task.complete`,
and leaving Complete is `task.reopen` first, then `task.set_state` at the
reopen's revision unless the unstarted state was chosen. The pin waits on the
preference model. The Client select (`screens/task/ClientField.tsx`, CS-4.12,
DP-19) changes an empty task's
client through `task.set_party` at the read revision; once the task has content
it is drawn locked, with the line "This task has content, so its client is
locked. Duplicate it without contents to start one for another client." and a
Duplicate without contents action. That opens `screens/task/DuplicateForm.tsx`:
a client choice (not the task's own) and the shell, the title and the subtasks'
names, each prefilled, editable and marked "Carried from the old task". Create
hands `{ recordId, client, title, stepNames, confirmCarried }` to the panel's
sender; a `CARRIED_TEXT_NAMES_CLIENT` refusal warns on each field it names
(`title`, `stepNames.<index>`) and Create waits for the person to tick the
confirmation, then resends with `confirmCarried: true`; editing a warned field
clears its warning and the next send is checked again. Any other refusal is
quoted; a landed duplicate's `detail.key` goes to `onDuplicated`, which the
dock opens. The field's facts are real (`realClientFacts` in
`screens/task/client-seam.ts`): the choices are `client.list`'s clients (C32),
and the task's client and content answer (S0-5) are `task.read`'s `client` and
`hasContent`; a client the list does not name is drawn "A client you cannot
see", which is also how a task under a client the reader's grants do not
reach reads (`clientSet` with `client` null, CS-4.12); an answer with no list
is unavailable. The form sends through the `duplicate` seam (`TaskPanel`'s
`duplicate` and `onDuplicated`); absent, the panel's own `realDuplicate` posts
`task.duplicate` with `confirmCarried` passed through. A made-up source is drawn
under the one Mock corner label (`SourceRegion`); a real one carries no label. The Category select
(`screens/task/CategoryField.tsx`, CS-4.16) offers Not set and the nine of `TASK_CATEGORIES` (a stored value off
the list stays as itself) and sends `task.set_category` with the id, or null
for Not set, at the read revision; it is a work label only and changes no
agent scope (R76). The Tasks board always offers the nine category chips with
service icons, followed by any other stored labels from readable tasks.
Ordinary clicks toggle several categories, matching any selected category;
an empty category stays selected after an address reload. Category selection
keeps the other filters and Review mode; All tasks clears the view.

The route registry is the router. `SCREENS` in `apps/web/src/screen-registry.tsx`
looks each screen up by route id and is keyed by `AuthenticatedRouteId`, so an
authenticated route added to `apps/web/src/routes.ts` without a screen fails
the typecheck. The screens build addresses with `pathTo` in `routes.ts` from a
route id and its parameters, never as literal strings. `ROUTES` is keyed by
route id, and each route's parameters are typed from its path: `pathTo` takes
`{ key }` for `agency:task-detail` and nothing for the others, and a missing
parameter is a type error. The sign-in gate is `gateOf` in `routes.ts`. The
tab's `storage` reaches `App` as a prop from `main.tsx`.

The task page is `TaskDetailScreen` and `Loaded` in
`apps/web/src/screens/TaskDetail.tsx`. The parts it draws live beside it in
`apps/web/src/screens/task/`: `Comments.tsx`, `DetailsForm.tsx`,
`Lifecycle.tsx` (the state buttons and the assignee select), `History.tsx` and
`Notices.tsx` (the heading and the notices above the controls). The server can
send a task with no title, and the board and the heading draw it as "Untitled
task" (`views/task-title.ts`) rather than as an empty line.

`/task/:key` for an external party (R4) draws `SharedTaskDetail` from
`task.read`'s `sharedTask` answer: the shared fields under their server keys and
the client comments, with no controls and no other read. The `sharedTask` key
picks the view, never the role (`TaskDetailScreen` in
`apps/web/src/screens/TaskDetail.tsx`). A revoked share draws the same denied
state as a revoked grant.

### How a write settles

Every write on the task page, in the proposals view (`views/proposals.tsx` and
the three files beside it) and
on the board goes through `useCommand` in `apps/web/src/records/use-command.ts`.
It sorts the answer once into one of five kinds:

- `ok`: stored. The settlement carries the server's answer (`Settlement<T>`),
  so a caller reads a command's echo from it rather than capturing the result
  by hand.
- `stale`: `VERSION_STALE`. Somebody else moved the record on first.
- `closed`: `SCOPE_NOT_GRANTED`. The refusal is about the reader, so asking
  again would only be refused again.
- `failed`: any other refusal. Nothing was stored.
- `unknown`: no answer arrived, so the write may or may not have been stored.

The refusal text is the server's, by code (`describeRefusal`). A caller adds
only what happens next, such as clearing the comment box or rereading the task.
Beside `busy` and `failure` the hook returns `closed` (sticky once
`SCOPE_NOT_GRANTED` answers, until the screen unmounts), `locked` (`busy ||
closed`), `conflict` (the last `stale` refusal) and `because` (the last
failure's text).

On the task page only a stale save of the title and due-date draft is drawn as
the draft conflict (`[data-conflict="version"]`). A stale lifecycle or assignee
press had nothing unsaved in it. It is quoted in `[data-conflict="moved"]`, held
above the read, and the task is read again (`Loaded` in `TaskDetail.tsx`).

The propose form and the comment box keep their attempt after an answer that
never arrived: an unchanged retry carries the same `operationId` and the
revision it was first sent at, so the server's register replays the original
result. The register compares every field but the identity, so a retry sent at
the revision a reread shows would be refused `OPERATION_ID_REUSED`; resending
the first revision is why a reread cannot break the replay. If the attempt never
arrived and the task has moved on since, the retry is answered `VERSION_STALE`
for that old revision and takes the stale path (`PendingComment` in
`Comments.tsx`, `PendingProposal` in `views/propose-form.tsx`). Any edit, or any
answer from the server, starts a new attempt. While that attempt is held they
say so
(`[data-propose="unresolved"]`, `[data-comment="unresolved"]`). A save of the
title and due date whose answer never arrived is retried under the same
`operationId` while the draft is unchanged, so a save that did commit is
replayed as the success it was ([API.md](API.md), "A replay of a stored
success") instead of being drawn as somebody else's change; any keystroke starts
a new attempt (`saveFields` in `TaskDetail.tsx`).

**A write whose answer was lost keeps its `operationId` until the server
answers.** The incident form, the duplicate, a subtask's Enter and the time log
hold each id keyed by the exact request it was sent with. An unchanged retry
presents the same id and the server's register replays the write it recorded,
so nothing is recorded twice; a changed request mints a new one, and any answer
from the server lets the id go. The comment box keeps its attempt while a
reply, a tab or Cancel is chosen, so posting the unchanged box to the same
reply again is that attempt. A draft's Create gives each part the id
`<create id>.<index>`, and a new tag's `tag.create` the id `<part id>.tag`, so
every run of one attempt sends the same ids (`record-incident.tsx`, `client-seam.ts`, `Subtasks.tsx`, `Time.tsx`,
`Comments.tsx`, `draft-parts.ts`).

The settings screen's writes go through `useCommand` too. `use-settings.ts`
keeps only what settings does with each kind, and its memory of the last
confirmed write is in `confirmed.ts`.

## Comments on a task

`task.read` has carried the task's comments since L3 (`docs/local/API.md`).
`/task/:key` draws them through `Comments` (`screens/task/Comments.tsx`). Each
one is an `article[data-comment-id]` carrying `data-audience`, with the audience
printed in words above the body. Who may read a comment is the one thing the
person writing the next comment needs to know, and a colour cannot say it. `InternalCommentView` (`core-wire/src/views.ts`, the server's own type) is the
internal reader's comment, with every field present. A shared comment is a
`CommentView`, whose fields are the catalogue's to choose, so the shared view
draws each one only when it arrived as text.

The conversation is three tabs (`Comments.tsx`, MP-4-5): Internal and Client
with their counts, and All activity with none, opening on Internal (R41). Each
reads in time order, and only the chosen tab's thread is drawn. The tab is the
audience: the form is `form#task-comment`, a required `textarea#comment-body`
and `button[data-comment="post"]`, and it posts a `note` to `internal` from
Internal and a `client` message to `client` from Client. On All the box is
disabled and `p[data-comment="pick"]` says to pick Internal or Client. Enter
sends; Shift and Enter is a new line. The tab is held above the read with the
unsent text, so a reread or a post keeps it. The reply door ("Reply in the task
panel") sits under the form. Posting goes through `task.comment` with the
revision the page holds. That command writes a record beside the task and
leaves the task's own revision alone, so nothing else on the page goes stale
because somebody said something.

**The list is the server's.** After a post the screen rereads `task.read`; it
never appends the comment it just sent. A screen that appended would be drawing
a row that may never have been stored, which is B7's failure in another
form.

**A refusal is quoted and the box is closed.** There is no grant read anywhere
in this build, so the screen cannot know whether a person holds `comment` before
it asks. It asks once. On `SCOPE_NOT_GRANTED` it draws the server's own code in
`p[data-comment="refusal"]`, disables the box and the button, and says why. A
second press reaches nothing; C2 counts the requests rather than trusting the
`disabled` attribute. Anything else the server refuses (an empty body, an
audience it does not have) is reported and the box stays open, because that is
something the person can fix. The refusal and the closure are held above the
read (`useHeld` in `TaskDetail.tsx`), so the reread after an unrelated write, or
Refresh, does not reopen the box. The propose form's authority refusal is held
the same way.

An unsent comment or proposal is held above the task read, per task and grant
(`useHeld` in `TaskDetail.tsx`), so a reread keeps it. A comment or proposal
refused `VERSION_STALE` rereads the task, keeps the text, quotes the refusal in
`[data-comment="stale"]` or `[data-propose="stale"]` and says to send it again;
the next press carries the new revision.

Keyboard: the tab strip is one stop whose arrow keys move between the three
tabs; then the textarea (with its `label` bound by `htmlFor`), the button and
the reply door, in document order. Nothing is reachable only by mouse. Before
MP-4-5 the box was photographed at 1480, 900 and
390 on 2026-09-23 with no horizontal overflow at any of the three. The
captures are held with the build run's evidence, not in the tree. The
dark-theme gap recorded below is this page's too: there is no dark build to
photograph.

## Proposals on a task

The task page draws every proposal on the task under the comments, out of the
`proposals` projection `task.read` already carries (`docs/local/API.md`,
"Proposal projection"). There is no separate read, on purpose. The
`versionId` an approve control sends is the version whose evidence and digest are
drawn beside it, from one answer, so the page cannot offer a decision on
something it never displayed.

For each lineage it draws the lineage's state, then its versions newest first. Each
version shows the purpose, the ceiling as money with the currency the proposal
named, the payload digest, the payload, and the evidence pack with its renderer
and its digest. After the versions come the gate's state, round and expiry, then
the decision chain as stored rows with their sequence, decision, round, decider,
instant and stored hash, then the reservation with what it held, what the work
reported spending, and its lease and attempt.

**Nothing on this screen is recomputed.** The evidence body and the payload are
printed as they were stored, because evidence that changed between the decision
and the display is the one thing a gate cannot survive. The hashes are the stored
values. A recomputed hash drawn as though it were the stored one would make a
tampered link look sound. And whether a gate has expired is the server's
`expired` field, never a comparison against the browser's clock, so a laptop a
few minutes out cannot offer a decision the server is certain to refuse or hide
one it would have accepted.

There are three states and no fourth. An empty projection says nobody has proposed
anything (`[data-proposals="none"]`). A task read that carried no `proposals` key
at all says so instead (`[data-proposals="not-carried"]`). An absent projection
and an empty one are different facts, and defaulting one to the other would
print "no proposals" over a projection nothing consulted. A read the server
denied never reaches this section, because `RecordState` draws the denial for
the whole task. There is no path from any of the three to sample data.

**The propose form** (`form#task-propose`) sends `task.propose` with the task's
own `recordId` and the revision the page is holding, the purpose, the ceiling and
the currency. The currency is the task cap's own, read from the server as
`capCurrency` on `task.read`, because `task.decide` refuses a version in any
other with `CAP_BINDING_MISMATCH` (`ProposeFields` in `views/propose-form.tsx`).
With no cap there is no currency to offer, so the form says so
(`[data-propose="no-cap"]`) and does not send. The amount is typed in dollars and converted to the server's minor
units once, in the client, because three places that each convert are three
places that can disagree. A refusal is quoted with the server's own code in
`[data-propose="refusal"]`. On success the form clears and the task is read again,
so the new version appears because the server has it and not because the form
drew what it sent.

**The decision controls** (`[data-decide="approve"]` and
`[data-decide="reject"]`) are drawn only on the head version, and each carries
the `data-version-id` and `data-gate-id` it will send. They are absent, with the
reason in `[data-decide="closed"]`, in four cases: when the gate is not pending,
when the server says it has expired, after a refusal about the reader's own
authority, and when the lineage is not `live` (cancelled, for example, which
`task.decide` refuses with `LINEAGE_TERMINAL`). That last reason names the
lineage state and says an authorised restart opens a new lineage. The screen
quotes a refused decision verbatim in `[data-decide="refusal"]` under the
version whose gate it named, whether or not that version is still the head, and
follows it with a fresh `task.read`. When a reread no longer lists the gate, the
quote is drawn under its lineage, and failing that above the list. A
refusal about the reader's authority closes every gate on the task, and the
other gates say so for the task rather than for this gate. A refusal like `PROPOSAL_SUPERSEDED` or
`GATE_ALREADY_DECIDED` is the server saying this page has stopped describing the
record, and the answer is to read it again, not to retry. `TaskDetail.tsx` holds
the refusal text above the read state, because the reread unmounts everything
under it. A message that vanished with the thing it explained would leave the
screen changing for no stated reason.

What this screen does not read back, and cannot:

- **This screen does not consult the capability read**, so it cannot know
  whether a person may decide before they ask. `session.capabilities` exists
  ([API.md](API.md#reads)), but only `/settings` reads it. A member without
  `task:decide` presses Approve once, reads the server's `SCOPE_NOT_GRANTED`,
  and the controls close. The answer is honest, but the first press of a
  control a person may not use is always a refused request. The same gap
  applies to comments.
- **Only the seeded admin holds `task:decide`.** The seed gives its admin
  `task:decide` beside six other `task` actions, `person:read`,
  `settings:manage` and `settings:read` (`GRANTS_BY_ROLE` in
  `scripts/local-seed.mjs`). A member holds neither `decide` nor `manage`, so
  the admin in each business can approve through the product and a member
  cannot. The browser case still
  issues its own `task:decide` grant through the authority path and revokes it
  afterwards, so its result does not depend on the seed.
- Rejecting sends `decision: 'reject'` through the same control and the same
  exact-version comparison. The change-round behaviour behind a rejection is the
  runtime's and this screen does not model it.
- **A form-driven `PROPOSAL_SUPERSEDED` is unreachable**, and this is the
  contract rather than a gap in the screen. The form sends no `lineageId`, so a
  second proposal opens a new lineage instead of adding a version to the live one
  (`core-runtime/src/propose.ts`). `decide` checks the gate's state before the
  version it carries, so when a page has gone stale its Approve lands on a
  superseded gate and the honest answer is `GATE_ALREADY_DECIDED`. The screen
  quotes whichever it gets and rereads either way. `cases-proposals.mjs` proves
  `PROPOSAL_SUPERSEDED` through the client, where a `lineageId` can be named, and
  the screen's own path separately.
- The agent's own path has no screen. Pickup, handback and the queue are stored
  and projected, and the web does not draw them yet.

## The settings screen

`/settings` is Settings General (MP-2-11, `screens/SettingsGeneral.tsx`), three
groups in one row pattern: a label, one quiet sentence, the control on the right.
**You** holds Appearance (Light, Dark or System, default System) and Guided tips
(on or off, and "Bring back N dismissed tips", its count derived with
`dismissedTipCount`, closed with its reason when tips are off or none are
dismissed), read with `preference.read` and written with `preference.save`, the
caller's own row only. **Notifications** writes nothing: in-app is drawn on and
locked, email is drawn not connected until AW-07b, and decisions and incidents
are drawn as never silenced. **This business** is the screen below, whose
`STEP_UP_REQUIRED` refusal shows its fix (sign in again), never the code, with
two more rows: the conversation and retention windows in whole days, each
written through its own command (`settings.set_conversation_window`,
`settings.set_retention_window`) with the same revision, conflict and refusal
handling (`settings/windows.tsx`). Single-operator mode (R5, #1781) is one
more row, on or off, written only through `settings.set_single_operator`
under `settings:manage` (`settings/single-operator-row.tsx`); its
`SINGLE_OPERATOR_REFUSED` (a second operator exists) is said in a plain
sentence on the refusal line, never the code. The drawer's correction cards
say the mode beside Launch, read from the same `settings.read` row only while
a card offers a decision, and a Launch the server refuses with
`ASTRA_REVIEW_MISSING` stays drawn, disabled, with that reason while the card
shows that version; rereads and failed reads keep it, and a new version or a
fresh drawer drops it (`views/correction-decisions.tsx`). A later refusal of the
settings read withdraws the mode it had shown. Neither changes who may Launch:
the server decides.

The appearance is applied at once (`appearance.ts`): `data-theme-preference` on
the root, which MP-1-1's before-paint step turns into `data-theme`, with a 500ms
crossfade while `data-theme-fade` is on. Signed in, the frame reads the person's
preferences once (beside the person menu's `session.person`) and applies the
stored appearance; the tab keeps a copy in `sessionStorage` as
`ops-astro.appearance`, which the before-paint step replays on a reload. Signed
out, the copy is dropped, so one person's appearance never opens the next
person's session.

The rail's width and fold (MP-2-3), the dock's one panel width and the sheet's
height (MP-3-2, MP-3-3) are the `rail.width`, `rail.collapsed`, `dock.width`
and `dock.sheetHeight` keys of the same store (`shell/layout-store.ts`). A
grip holds its moving value itself; the key is saved once when it is let go,
and a fold saves at once. The tab keeps a copy per business as
`ops-astro.layout.<business>`, naming its person, so a reload draws the layout
on its first render; another person signed in to the tab never reads it, and a
switch or sign-out removes it. The read then brings what another device saved.

Preference saves through one client leave one at a time, each once the last
has answered (`data/preference-saves.ts`), so the last change is the one the
store keeps: the appearance, a task fold, the rail and the dock alike. A read
started before a save never overwrites what that save changed; the screen keeps
the newer choice. A save whose answer was lost can still arrive late: each save
carries its number on the page (`data/save-order.ts`), and the server leaves out
one the page has already followed. A refused save's reread counts from that save, so a later
save, queued or landed, keeps its choice, and the refusal and its reread end
with their reader, so neither reaches another business or person
(`settings/you.tsx`).

This business draws the two settings the model classifies `operation`:
`four_eyes_threshold` and `client_sign_off_required`. Each is written through
the command that owns it, `settings.set_four_eyes_threshold` or
`settings.set_client_sign_off`, with an `operationId`, and with an
`expectedRevision` when the read carried a revision for that row. The screen
says that both settings are stored and shown, and that no operation applies
either yet (`apps/web/src/screens/Settings.tsx`).

**The values are the server's.** The screen asks `settings.read` on open and
after every write, so the number beside a setting is the business's and not this
browser's memory of its own write. Each row draws its value and its `updatedAt` in
`p[data-settings="four-eyes-value"]` and `p[data-settings="four-eyes-updated"]`
(and the same pair for `sign-off`). The read goes through `useRead`, so the
generation counter and the denial floor apply to it as to any other read.

The screen draws four states, and none of them shows a value: `loading`, `denied`
with the refusal verbatim, `unavailable` with the absence stated as an
absence, and `empty` for a business holding no rows. The state is on
`div[data-settings="read"]` as `data-outcome`.

The "Last confirmed by this browser" line (`p[data-settings="four-eyes-known"]`
and `sign-off-known`) and the not-readable banner
(`p[data-settings="not-readable"]`) appear only while `settings.read` is
unavailable: no answer, an answer that is not JSON, or a non-2xx without a
refusal, which is what a missing route gives. They never appear when the read is
refused. `SCOPE_NOT_GRANTED` is the server declining to tell this reader the
value, and nothing stands in for it. The refusal also removes the cached value
and marks the session. After that, a later unavailable read, in the same screen
or after a remount, still shows "not known", and a write confirmed before the
next authorised read is not cached. An authorised read lifts the mark. The cached
value lives in `sessionStorage` under `ops-astro.settings.<business>`, tagged
with the session that wrote it, so another session in the same tab sees "not
known". `SessionStore.clear` in `apps/web/src/session/token.ts` removes it at
sign-out and when a 401 refusal ends the session. A save answered after sign-out
caches nothing. It notes the session generation (`sessionGeneration`) when
pressed and writes only if no session has ended since. A confirmed save is
written to the tab's storage when the server answers, whether or not the screen
is still mounted, and never from a React state updater. If a refused read's mark
is written in the same moment, the mark wins, so a later unavailable read in
that session draws nothing. A save answered after its screen has closed is
judged against the stored deny mark as well as the screen's own last hold,
because another screen in the same session may have been refused since
(THERMO-RECHECK-4 R4W1).
`tests/surfaces/settings-denied-fallback.test.tsx` and
`tests/surfaces/settings-late-save.test.tsx` hold both.
`tests/surfaces/settings-storage-writes.test.tsx` holds that no storage write
runs inside a state updater, with a positive control, so a React rename of
`basicStateReducer` fails the control rather than passing vacuously (R4W2). The server's value and
the cached one are never on the page together, and the screen never draws the
shipped default.

**`session.capabilities` opens the controls.** `settings:manage` in the grants
opens them. Its absence closes them and names the scope in
`p[data-settings="capabilities-because"]`, sending nothing. A refused
capability read closes them too, because a screen that cannot find out what
somebody may do does not guess in their favour. An _unavailable_ capability
read leaves them open. Nobody decided anything, and closing on an absence would
make the screen unusable against a build that has not landed the read.
A `SCOPE_NOT_GRANTED` on a write closes them whatever the capabilities said,
since a grant can be revoked between the read and the press. The state is on
`div[data-settings="capabilities"]` as `data-outcome`.

**`VERSION_STALE` is a conflict, not an error.** The screen rereads, draws the
server's value beside the person's draft in `div[data-settings="conflict"]`
with `conflict-server` and `conflict-draft`, quotes the refusal, and waits.
Until the reread answers, the server's value is shown as not known yet
(`ConflictBlock`, `screens/settings/panels.tsx`), because the row in hand is
the one that lost.
The overwrite takes a second explicit press on
`button[data-settings="confirm-four-eyes"]` and goes out against the reread
revision. Until the reread has answered, the controls are closed. The second
press writes over only what the reread showed. If the reread is refused or
unavailable, the press writes nothing (`writeOver`,
`screens/settings/use-settings.ts`). The screen never retries by itself.

Keyboard path: `settings-four-eyes -> settings-four-eyes-off ->
save-four-eyes -> settings-sign-off -> save-sign-off`. Measured at 1480, 900
and 390 with 0px of horizontal overflow at each.

Not built: the read carries `conversation_window_days` and
`retention_window_days` and nothing in the web has a home for them.

## What the five read states mean

`views/record-state.tsx` draws each one differently and never substitutes data:

- `loading`: the read is in flight.
- `ready`: rows arrived.
- `empty`: you are permitted to see the collection and it has no rows. Not a
  failure, and never drawn as one.
- `denied`: the server refused. Its code is shown verbatim, because a refusal
  a person cannot quote is a refusal they cannot get help with.
- `unavailable`: the API did not answer. Nothing has been decided about your
  access.

Before anything draws it, a read is a `ReadState` (`data/authorised-read.ts`), a
union on `outcome` with one member per state, so a reader that narrows on
`outcome` gets the non-null field without a check. `loading.previous` is the
last answer, kept while a reload is in flight. It is null on the first read
and after a denial or an outage, because those already dropped it.
`RecordState` still draws the loading state rather than that value.

There is no path from a failed read to sample data anywhere in this application.

## Tests

```
pnpm exec vitest run tests/surfaces
```

These suites have no config of their own. The root Vitest config collects
`tests/**/*.test.tsx` alongside `tests/**/*.test.ts`, so `pnpm test` picks them
up with everything else. The command above runs this lane's suites on their
own.

The `.ts` suites need no browser: route derivation and the envelope against a
stubbed `fetch`, and the generation/denial ordering in `authorised-read.ts`. The
`.tsx` ones mount into jsdom, declared per file with a
`// @vitest-environment jsdom` docblock rather than in a config, so a file says
for itself what it needs and a new one needs nothing added anywhere else.

None of them touches the API, and none discharges a browser acceptance case.
They prove the wiring; B1 to B7 prove the product.

## The browser checklist, in one command

```
pnpm verify:browser
```

That runs `tests/browser/slice-acceptance.mjs` against the stack already
serving on 5190/8790, writes every case into `RESULTS.md` with a screenshot
each, and exits non-zero if any case failed. It is the whole checklist in one
place: B1 to B7, N1 to N7 including the real N6 revocation harness, and every
other case group in the table below.

The screenshots and `RESULTS.md` go to the directory `SHOT_DIR` names, which
defaults to `.local/evidence/browser` inside the repository and is created if it
is not there. The default is gitignored and belongs to the clone rather than to
one machine, so anybody who has it can run the checklist and read its table
without first recreating somebody else's folder. A coordinator's run sets
`SHOT_DIR` to gather the evidence with the rest of the round's.
`node tests/browser/keyboard-and-widths.mjs` takes the same default and the same
override. `DOCKER_BIN` names the `docker` binary the database cases call, and
defaults to `/usr/local/bin/docker`, which is where a machine that does not put
it on the agent's `PATH` still has it.

It is evidence, not a check, and it is not cheap. B7 kills the API under a
mounted page, and B6 then restarts the API and stops and starts a Postgres
container, keeping its volume (`cases-b6-b7.mjs`). Before it stops anything B6
makes two tasks of its own, one with a pending gate and one approved and picked
up by the alpha agent so it has a lease and an attempt, and afterwards the alpha
agent hands that lease back to the restarted API. The settings cases issue a
live `settings:manage` grant of their own through `issueGrant`, revoke it in a
`finally` and put back the threshold they wrote (`cases-settings.mjs`). The
proposal cases do the same with `task:decide`, so their result does not depend
on the seed (`cases-proposals.mjs`), and N6 revokes a grant through
`revokeGrant` for real. Each of those restores what it changed, but it changes
it, so run this when you want the table and not on every edit.

The run is made of one module per case group, so a group can be read or
changed without reading the rest:

| File                       | Cases                                                                                                                                                      |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `harness.mjs`              | sign-in, the in-page client, screenshots, the results table                                                                                                |
| `cases-b.mjs`              | B1 to B5, the journey and the reload                                                                                                                       |
| `cases-n3-n5.mjs`          | protected fields, system fields, replay and revision                                                                                                       |
| `cases-n6-n7.mjs`          | N7 input tampering, N6 revocation (fenced in `n6-fenced-revocation.mjs`, cases in `n6-revocation.mjs`)                                                     |
| `cases-n1-n2.mjs`          | another business, and a member with no grant                                                                                                               |
| `cases-create-retry.mjs`   | R1, retrying a create whose answer was lost                                                                                                                |
| `cases-task-drafts.mjs`    | D1, the explicit Save or Discard of an unsaved detail                                                                                                      |
| `cases-session-expiry.mjs` | SX1 to SX3, an ended session reaching sign-in and returning to the same task                                                                               |
| `cases-c58-no-draft.mjs`   | ND1 to ND3, an unsaved edit in no browser store after access ended, the 12-hour limit and signing out                                                      |
| `cases-b6-b7.mjs`          | the API down, the process and database restart, and a pending gate, a lease and an attempt across it                                                       |
| `cases-comments.mjs`       | C1 a comment posted and reloaded, C2 a member refused once                                                                                                 |
| `cases-settings.mjs`       | S1 the screen's provenance, S2 a member stopped, S3 the value comes from the read, S4 closed by capability with no request, S5 a stale write as a conflict |
| `capabilities-denied.mjs`  | CD1 a member's capability read drawn, CD2 a member with no grant drawn as denied with no write sent                                                        |
| `cases-proposals.mjs`      | P1 a proposal drawn with its evidence, P2 an exact-version approval, P3 a stale version refused                                                            |
| `i10-open-page.mjs`        | I10, an open task page whose record grant is revoked through `grant.revoke`                                                                                |
| `r4-shared-page.mjs`       | R4, an external party's shared task page, revoked through `grant.revoke` while open                                                                        |
| `surface-final.mjs`        | D03 and D05 through the page's own client, and R4X the external party's reads (`external-party-reads.mjs`)                                                 |

### What B6 restarts

B6 restarts `ops-astro-local-pg` with the `ops-astro-local-pgdata-17` volume by
default, which is the registered run. A stack of your own names its pair, and
B6 restarts the API on `API_URL`'s port:

```
B6_PG_CONTAINER=ops-astro-webrs-pg B6_PG_VOLUME=ops-astro-webrs-pgdata \
WEB_URL=http://127.0.0.1:5197 API_URL=http://127.0.0.1:8797 \
  node tests/browser/slice-acceptance.mjs
```

The live pair goes through `scripts/local/db-down.sh` and `db-up.sh`, as it
always has. B6 stops and starts a named container with `docker` directly,
because those two scripts only know the live name. `restartTargetOf` in
`harness.mjs` refuses `ops-astro-datafix-pg`, its volume, any `supabase_*` name,
and a container named without its volume. The refusal happens when the module
loads, so the run exits before any case has run.

B6 records four rows. The first is the task from B1 to B5, read again after the
restart. The second is the pending gate: lineage, version and gate ids, the gate
still `pending`, not expired and with no decision. The third is the reservation,
lease and attempt. The screen and `task.read` must each give the same answer as
before the restart. The fourth is the hand-back. A run that skipped it would
leave the agent's delegation live, and the next run's pickup would be refused
`DELEGATION_ALREADY_LIVE`. The screenshots are `B6-runtime-before-*.png` and
`B6-runtime-after-*.png`.

`cases-b.mjs` assigns the task to noah's person, chosen by id rather than by
label. It finds that person through the login whose subject is noah's in
`.local/synthetic-users.json`, which is the same link the seed makes. The seed
takes the display name from that file (`Noah Patel`), and its placeholder cast
is auth:seed's own list, so a seed run before auth:seed names him the same
(#2417). A database seeded before that change may still hold an older
`Noah Alpha` as well. B2 passes on either, because the name is only quoted in
its row.

S5 reads the conflict block only once `conflict-server` shows `999` and
`conflict-draft` shows `1200`. The block draws as soon as the refusal arrives
and fills in the server's value only after its reread lands. A read taken
before that finds `VERSION_STALE` with the person's draft drawn, "The server
holds: not known yet, reading", and the controls disabled.

`n6-revocation.mjs` and `keyboard-and-widths.mjs` also run on their own
(`node tests/browser/<file>`).

I10 (`i10-open-page.mjs`) differs from N6 in how it revokes. N6 calls the
internal `revokeGrant`. I10 has a grant manager call `grant.revoke` on the
running API while a member's `/task/` page is open, and the member's only
authority is one record grant. It records three rows: the next fetch is denied,
an authorised response held back from before the revocation does not restore
the task, and a later read is still denied. It runs after P and before B6/B7
(`casesI10OpenPage` follows `casesProposals` in `slice-acceptance.mjs`),
because P issues and revokes a grant and B6/B7 stop the API. The last recorded `pnpm verify:browser` run with these rows in it
was at `d62f1bc`. None is recorded at this head.

The R4 rows (`r4-shared-page.mjs`) follow I10's order on an external party's
shared page: the shared view opens, the next fetch after `grant.revoke` is
denied, an authorised response held from before cannot restore it, and a later
read stays denied. They run after I10 (`casesR4SharedPage` in
`slice-acceptance.mjs`). The revoked
read answers 403 `AUTH_NO_MEMBERSHIP`, because with its only share gone the
party has no standing left to resolve (`resolveLogin` and `standsOnShares` in
`packages/core-records/src/identity/login-resolution.ts`). An unshared sibling
task or the board answers `NOT_FOUND` while the share is live (the row's
`outsiderNotFound` in `READ_CATALOGUE`,
`packages/core-commands/src/reads/catalogue.ts`, checked by `serveRead` in
`reads/dispatch.ts`). Neither leaks content.

`surface-final.mjs` runs after R4 (`casesSurfaceFinal` in
`slice-acceptance.mjs`). D03:
`task.update` naming `client`, `client_visible` or `delegate` is refused
`TRANSITION_PROTECTED` and the stored row is unchanged. D05: a classified
`preset.plan` is accepted and one with an unclassified field is refused
`PRESET_FIELD_UNCLASSIFIED`, neither adding a `field_defs` row. R4X: the
external party reads its shared task, is refused the sibling task and the
board, and is refused the shared task after `grant.revoke`. Every call goes
through `operations/client.ts` inside the page. Both files also run on their own.

`pnpm verify:browser` exits zero only when every row passed. `writeResults`
returns the rows that did not pass, whether failed, pending or unrun, so a run
that stopped early, or that recorded a required case as pending a sibling lane,
cannot leave the command looking like an accepted one. The `pending` and `unrun`
labels stay in the table, because they make a partial run readable; they no
longer buy a zero exit. The last recorded `verify:browser` result is 88 of 88 at
`d62f1bc`. None is recorded at any later head, the integrated head included, so at this
head the browser checklist is unrun
([PROOFS.md](PROOFS.md#current-counts-and-what-they-are)).

### Cases address controls by attribute, not by text

Two buttons on `/task/:key` read **Save changes**: the edit form's own
`form#task-fields button[type="submit"]`, drawn by `DetailsForm` in
`apps/web/src/screens/task/DetailsForm.tsx`, and the unsaved-changes bar's
`button[data-draft-resolve="save"]`, drawn by `Loaded` in
`apps/web/src/screens/TaskDetail.tsx`. Both submit the same form. The bar's
button is outside it and reaches it through `form="task-fields"`, so whichever
one is pressed, a cleared title is refused. A case that asks for the button by
its name matches both and fails on the ambiguity, so B4 presses the form's
submit, the honest control for a case that edits the fields and then saves
them. The three state buttons (`Lifecycle` in `screens/task/Lifecycle.tsx`)
are pressed through `button[data-lifecycle="start"|"complete"|"reopen"]` for
the same reason. On a completed task Start is disabled, titled "A completed
task is reopened first.", because the server refuses it with
`TRANSITION_NOT_PERMITTED`. Reopen stays enabled and sends the fixed reason
"Reopened from the task page." that `task.reopen` requires (`completed` on
`Lifecycle`, and the reopen body, in `TaskDetail.tsx`). A second control that happens to share a word cannot make an
attribute the screen owns ambiguous.

## Known gaps against the pinned mockup

Recorded rather than closed. The mockup is the visual source; these are the
places this build does not yet reach it.

- The board draws nine pinned columns. The client's name and the comment
  counts are not stored yet and draw the ported "not set" dash.
- No facet menu, presets, undo/redo, typeahead or column drag-resize.
- The task page draws the Agent pane (MP-6-1 to MP-6-5): the run, its gate,
  checks, scope and token panel from `task.read`, and a person's word on an
  unknown effect (C54: the three outcomes and the write-off). The pane sits in
  the task page's own column, not in the dock.
- Comments are built, in the tabbed Internal / Client / All
  activity conversation; replies, edits, deletes and the Answered, Seen and
  Not acknowledged signals are not built yet, and history stays its own
  section below.
- **`system` is never offered as a comment kind.** The API takes `note`,
  `client` and `system`; the form offers no kind at all, because the tab
  decides it. A system comment is one the
  product writes about itself, and a box letting a person post one by hand makes
  every system note on a task unreliable evidence of anything.
- **The exact-revision path is proved only where the read sends a revision.**
  The screen writes `expectedRevision` for a row whose `settings.read` answer
  carried `revision`, and not otherwise. `business_settings` has the column
  from migration `0020`, and on this head `settings.read` projects it on every
  row (`readSettings` in `packages/core-commands/src/reads/settings.ts`). A
  running API built from an older head does not send it. Where it does not, the
  path and its `VERSION_STALE` conflict are held by mounted cases alone, and
  browser row S5 records `pending` with the reason. Where it does, S5 runs with
  no edit. Which of the two happened is in S5's own row, not in this document.
- An unsaved edit does not survive re-login. When the session ends the draft
  goes with the screen, and the notice on `/sign-in` says so rather than
  implying it was kept. Preserving a draft across a sign-in would mean holding
  edited record content for an unauthenticated tab, which is a larger decision
  than this slice makes.
- Signing in to a different business than the one that was interrupted does not
  reopen the held address. A task key is business-local, so the same
  `/task/<key>` names a different record in each business; the application goes
  to the new business's board and says which business the held address belonged
  to. Offering to switch back, or carrying more than one interruption, is not
  built. The interruption keeps the business key, which is the word in the URL
  prefix, and never the token.
- Fonts, icons and the brand marks are bundled, each with its licence recorded
  in `packages/ui/assets/licences.json` (MP-1-2): Funnel Display, Funnel Sans
  and Chivo Mono under the SIL Open Font License, Lucide's icons under ISC,
  and the project's own wordmark and planet mark. The build copies the record
  and the licence texts into its output.
- Text is set in the 23 styles of the declared scale, `--type-<name>` in
  `packages/ui/src/styles/1-tokens.css` (MP-1-4). A rule sets text with the
  style's `font`, `letter-spacing` and `text-transform` together, or not at
  all; `pnpm type:census` refuses any other size, weight, family, line height,
  tracking or case, and lists the four exceptions a ruling keeps (strong text
  at the medium weight, the two larger button labels, the run hero's mono
  figure). A stat number keeps one size at every width. Inline `code`, `kbd`
  and `samp` take the mono style from the base layer. The census reads the
  sheets, including keyframes and escaped CSS names. It ignores important
  declarations inside keyframes, as the browser does, and refuses malformed
  CSS or an invalid priority with the source file and line. The MP-1-4 visual match also measures every built page as the
  browser draws it, so an element left on the browser's own default is caught.
- Charts are hand-drawn SVG in `packages/ui/src/kit/charts.tsx` (MP-1-5), with
  no chart library: line, column with a dashed line, donut, gauge, score dial,
  sparkline and the true-scale funnel, shown on `/gallery/`. Line and column
  charts measure their width with the browser's resize observer and redraw
  when shown or resized. Line, column and donut charts are one tab stop each;
  the arrow keys walk the points, and hover or focus shows the value. A
  second quantity gets its own labelled right-hand axis. They take the
  mockup's paint: a donut's slices ink, accent, lilac, lilac deep, ink muted
  and ink faint in that order; a sparkline the accent; a score dial's number
  at the medium weight. No page draws a chart yet; the Executive page
  (MP-14-3) is the first.
- Layouts are written for 1480, 900 and 390. Photographed at all three, light
  and dark, on 2026-09-23 with `node tests/browser/keyboard-and-widths.mjs`,
  which writes `width-<w>-<theme>-<page>.png` into `SHOT_DIR`; that run's
  captures are held with the build run's evidence. What the twelve captures show:
  - **There is no dark theme.** Eleven of the twelve light/dark pairs are
    byte-identical; the app does not answer `prefers-color-scheme`, so a person
    who has chosen dark gets the light build. The twelfth pair differs only
    because a task was created between the two captures. This is the largest
    gap of the four and the only one a person would call a defect.
  - No horizontal overflow at any of the three widths, on either page.
  - At 390 the sidebar is gone, and with it the only navigation apart from the
    breadcrumb. A person who lands on a task deep-linked has `Projects` in the
    crumb and nothing else.
  - At 390 the task page's assignee section could still be drawing
    `Loading the people…` after the record itself was on screen: two reads,
    two arrival times, and the slower one a block of text in the middle of the
    form. Fixed by MP-1-3: it now draws a field-shaped placeholder, and the
    words are kept for a screen reader.

  Recorded, not fixed.

## Docs page addresses

Choosing a Docs page in the tab opens `/docs/?page=<id>`. Reloading or pasting
that address opens the named page through the existing `docs.page` read.
Choosing another page preserves any client query beside it. A Docs dock keeps
its own page choice without changing the tab's address.

Tab history tags each entry with the current business, person and session
generation. Switching business or person opens the destination's bare path.
Back and Forward strip the query and fragment from entries held under an older
generation before drawing them. This rule also covers Clients' `?client=`
choice. Old untagged history entries are cleared on traversal; an untagged
initial link is admitted under the current session. A new fragment on the same
page keeps its selection.

Signing in after an expired session starts a new generation, even for the same
person, so its held address also opens without a query. An in-session step-up
keeps the generation and the page choice. These are screen reset rules. The
server still checks the business and `docs:read` on every `docs.page` request.

## Team chat page

The agency rail lists joined open channels, invite-only groups and direct conversations under Chat.
`/chat?conversation=<id>` opens a conversation, and a message hash scrolls to and marks that message.
The rail shares one `chat.conversations` read with the page. It does not read message histories.
The Team panel keeps its existing layout and commands.

The page groups messages by author within five minutes and separates days and unread messages.
Its plain-text composer binds picked people to their ids and carries those ids through the existing
outbox, including retries after a reload. Task references use `#T-48` syntax. A readable task draws
as a chip and opens the existing editable task panel. A missing or refused task remains plain text.
Copy link and Make a task are the two message actions. The channel dialog offers Everyone on the team or Invited people only. An open channel needs
a name and permits no invitees; an invite-only group requires two teammates. Browse channels
opens `/chat?browse=channels`, searches names and descriptions, and joins or opens a channel.
Joining never reveals messages from before that join. Conversation introductions show the
description, creator and date; creators and managers can edit the description. Description
saves send only that field, preserving concurrent name changes. Pending dialog writes disable
submission, retain operation ids for unanswered retries, and retire responses after a reader
change.
