# Current product decisions

Public technical baseline, consolidated 8 September 2026 from Nathan's
confirmed decisions of 6 and 7 September and the 8 September foundation
specification. Later amendments carry their own dates. **Amended 10 September
2026**: engineer approval for the eight protected components was withdrawn
and replaced by a green conformance proof per affected component, per
[ADR 0049](adr/0049-senior-engineer-signed-engagement-stop-authority.md).
This document supersedes earlier public summaries where they differ. It does
not approve implementation, publication, or service activation.

The maintainer's confirmed decisions govern direction. This file carries the
public baseline; ADRs explain its trade-offs and tickets define executable
scope. New decisions must be recorded here before a ticket relies on them.
Private conversation history cannot be an implementation dependency.

## One tracker for Ops Astro, 22 December 2026

Use the [Ops Astro issue tracker](agents/issue-tracker.md) for planning
and delivery under [Build and release Ops Astro #3439](https://github.com/LaunchAstro/ops-astro/issues/3439).
This supersedes only the plan location in OD-14. The product decisions
and OD-06 workflow stand. Preserve earlier references as history.
Archive the former tracker with a dated notice only after
[transfer verification #3441](https://github.com/LaunchAstro/ops-astro/issues/3441).

## Owner decisions, 6 to 10 December 2026

Recorded 10 December 2026 from the owner's own words, given by voice or in
chat to the round's director during the December tasks round. The round's
notes and register are kept off this repository; each decision names its
register item (`reg 46g` and so on) so it can be traced there. The
[owner record index](plan/owner-record-2026-12.md) links every decision to its
tickets, mockups and pull requests. Status reads: **built** (merged on main),
**ticketed** (open ticket), **waiting on owner**, or **no ticket** (listed as
an orphan in the index). A superseded decision stays here, marked.

Fleet mechanics from the same days (how many agents run, which model writes
or reviews, seat usage, test runs, landing speed, context hand-offs) are not
product decisions and are not recorded here. They live in the round register
and in Code Factory's variants.

### OD-01 The task system is for the whole team, 6 December

> "team members using that whole system to be able to create tasks like
> asana have an agents add tasks into that system and be able to start doing
> time tracking"

Tasks is the working section: people create, assign and work tasks the way
they would in Asana, agents add tasks, and people track time on tasks. Status:
built in part (tasks, timer, My time #2556); continuing. No single umbrella
ticket (reg 1).

### OD-02 Staff preset, new tasks start Active, 6 and 7 December

> "let's just go ahead and go yes to all"

The Staff preset is one explicit Access action granting task read, write and
comment, time write, person read and docs read on the whole business. An
accepted invitation grants nothing. No copyable invite link until mail works.
New tasks start Active, not Needs review. Status: built (#2559, #2582); #2600
(recurring tasks also Active) answered no (reg 16, 28, 46).

### OD-03 No test login on production, 7 December

> "we don't need to do some sort of test login ... we'll just have their own
> regular logins"

Staff use their own logins. Agents check production signed out, or a local
copy. **Supersedes** reg 28 item 4 (a Staff-level test login). Status:
decided, nothing to build (reg 29).

### OD-04 Projects removed; the team starts fresh, 7 December

No existing tasks are moved in. Projects is removed as a concept: tasks and
subtasks only, no Projects tab or wording. Status: built (#2594 for #2585;
#2583) (reg 30).

### OD-05 Docs with no folder offers to make one, 7 December

> "we'll go yes to both"

Docs with no folder says "make a folder first" with a button that makes one.
The four hook-up fixes go before the owner's UI list. Status: built (#2579,
#2580, #2581, #2583) (reg 31).

### OD-06 How product changes move, 7 December

> "ticket to spec and spec to build ... making sure that it's all very well
> documented and things don't just get lost"

UI changes are seen on a local preview first, then go to production on the
owner's go. Back-end needs are talked through with him, then ticketed. Plan
before build: map, grill, spec, tickets, de-duplicated against existing
tickets, with the decisions written on the tickets. Quick UI components may be
prototyped on sample data first, then promoted through the normal path.
Status: in force (reg 25 to 27).

### OD-07 Releases: land the list, then one deploy on his code, 7 to 10 December

> "we can save the going live until everything's like essentially finished"

Production deploys go out on the owner's go, as one batch at a fixed ref once
the queued work has landed (reg 34, 46c, 46v). The Xero contact id (#2679)
rides a normal deploy (reg 46s). **Supersedes** reg 46 ("each alone") and reg
46c ("#2679 deploys alone"). Deploys ran on 7 December and the morning of 10
December. Status: in force.

### OD-08 Deploy wizard: he types only his secrets, 10 December

> "you just essentially do the bitwarden unlock in the authenticator and then
> it's good to go"

A deploy starts from one double-click on the laptop. The owner types only the
machine password, the password manager's master password and the 6-digit
code, which is his go. Every other step runs on rails and stops in plain words
on any red. The checks stay. Status: built (#2863); follow-ups ticketed
(#2870, #2872, #2876) (reg 47b, 47d).

### OD-09 One code for an 8-hour deploy session, 8 and 9 December

The owner first asked that one authenticator code cover an 8-hour working
session (reg 46f), then brought it forward (reg 46n), then **withdrew** the
rush: "I don't want code ceremony, work on the crm first" (reg 46q). Status:
ticketed as later work (#2756).

### OD-10 Sign-in without the Business box, 8 and 9 December

> "why is this business bar here it shouldn't be there ... get it done now"

Sign-in asks for email and password only; the server finds the login's one
business. One email is one login. Status: built (#2752 for #2717, #2782,
#2820, #2804) and switched on with the 10 December morning deploy (reg 46g,
46t).

### OD-11 Stay signed in while active, 10 December

> "you need to be logged in as long as your session is active like i want it
> to be the same as cloudflare"

A signed-in person stays signed in while they keep using the app. A session
ends after a long idle period, on sign-out, or at once on revocation. Nobody
is signed out mid-action without warning. Closing the browser may end it.
Sign-in work, hardened; he sees the idle length before deploy. **Supersedes**
the 12-hour cap in #2186's title. Status: ticketed (#2186).

### OD-12 Settings > Access rebuilt on Cloudflare's structure, 10 December

> "it is a steaming hot pile of garbage ... redesign it using cloudflare as a
> reference"

Members list, person page and grant screen, reworked together. One row per
permission under collapsed area headings; level tick columns View, Edit and
Full access, right-aligned, each row offering only the levels it has; the
area's n/m count in the same column; nothing ticked means no access. The four
levels are screen-only over the unchanged server grants. Edit is read,
comment and edit; Assign sits in Full access, so the staff set reads Edit.
Holdings that match no level show Custom with a Details link, never rounded.
Money areas say Full access needs a recent second factor. Ops Astro's own
styling: Cloudflare gives the structure only. Search, Bulk select and tick
alignment fixes as listed on the ticket. New screenshots to him before merge.
**Supersedes** the first pass (Read, Edit and Manage boxes; the first #2865
shots, not accepted) and the 11:55 "match Cloudflare's spacing" line, struck
at 11:57. The owner's own owed grants wait for this screen. Status: ticketed
(#2865, #2875); PR #2874 held; rework shots waiting on owner (reg 47c, 47e,
47j, 47p). Mockup: [access-2865](../designs/access-2865/README.md).

### OD-13 Client onboarding comes first, 10 December

> "the ability to be able to go in and essentially have the documents set up
> for the client ... that's the real main thing"

Priority: a client logs in, fills in their brand voice questionnaire, website
onboarding and References, and the team sees it on the client record. Access
and the spacing pass take spare capacity only. Pace is measured by finished,
usable work, not merges. Status: in force; tickets #2724, #2742, #2733,
#2734, #2878, #2735 to #2744 (reg 47f, 47m, 47p-2).

### OD-14 One client record, built to last, 8 December

> "can we just build it to last so we're not having to rebuild or cobble
> together a different system in the future"

The CRM is built on the roadmap's custom-field records model (Salesforce and
HubSpot style, not a fixed schema), everything in the one Supabase database.
The clients and people rows stay the access anchors; each has a record with
the same id holding every fact. The full roadmap field list goes in now.
Contact role, period and main contact sit on the link. The record opens from
the Clients list. The Xero contact id is pasted and marked unverified, under
billing:manage; a live Xero connection is later. Agents may edit client facts
within their delegation, and a client's no-agent-edits switch is always
honoured. The roadmap is the CRM's plan of record, through the full spec,
tickets and build chain. **Supersedes** the shortcut of plain columns on
`clients`. Status: built (#2650, #2644, #2679 for #2643, #2753 for #2703,
#2797 for #2708, #2681); spec #2641 open (roadmap#980; reg 35 to 38).

### OD-15 Custom fields, 9 December

> "we'll go with your recommendation for all of those"

Only settings-manage holders change a business's fields, never agents.
Starter options: lifecycle Lead, Prospect, Onboarding, Active, Paused,
Former; source Referral, Website, Pitch page, Outbound, Event, Other. A change
is shown and applied in the same sitting, with history. The self-serve field
screen is its own ticket. Status: ticketed (#2645); PR #2866 accepted at merge
(reg 38, 46x, 47h).

### OD-16 The client system follows the Hub mockup, 10 December

> "we're not just like doing some sort of dinky version here we're doing like
> setting up the groundwork to actually piece together a full proper
> functioning element"

The target is the Hub mockup's client experience (clients table, side client
list, client card, later a full client workspace), extending the
[12 October visual reference](#projects-and-tasks-visual-reference-12-october-2026)
to the client screens. The whole client system is mapped in stages (CRM,
connections and signals, projects, reporting, client review) so stage 1 does
not box the rest in. Stage 1, as cut on 10 December: the clients table
(client, contact, tags, services, monthly value; search), a Leads tab (a lead
is a client with lifecycle lead), the side card with More details and the
Xero id, client tags (one editable list separate from task tags, one
type-ahead box), industry as a type-ahead fact, each client's Docs folder with
the voice pack in it, and tasks linked to a client. A click opens the card in
the side panel. Monthly value is typed by hand for now. Everything in stage 1
is agent editable on the existing commands. Unbuilt parts of the mockup are
drawn disabled with a tooltip, not hidden. **Moved to stage 2**: the activity
log with last contacted and waiting on us, filled by email sync (first
answered as stage 1 hand entries). Target: CRM, leads and the activity log by
January. Status: ticketed (#2924, #2928, #2929, #2930, #2932, #2933, #2934,
#2935, #2936, #2937); several PRs open (roadmap#986, roadmap#987). Mockup:
[hub-clients](../designs/hub-clients/README.md).

### OD-17 Client record spacing, 10 December

> "the word contact is too close to the box edge ... we should be able to like
> have the edit make admin and remove on the same line"

Headings off the box edge, less padding on one scale, row actions on the
row's line; before and after shots to him. Status: ticketed (#2886).

### OD-18 Brand voice questionnaire rebuilt inside Ops Astro, 8 December

> "let's get it rebuilt inside Ops Astro"

The questionnaire, with its conditional logic, is rebuilt in Ops Astro (from
scratch with the voice app as reference is fine). Answers sit on the client's
record. Clients get their own logins on the Ops Astro address (sign-in work,
hardened). One login is one client is one questionnaire; a second business
uses a second email. Everything on the voice site moves in: sign-in,
questionnaire, voice pack review, References uploads and files, website form.
The voice site's address points at the new form. A wider client portal is the
direction, not this build. **Supersedes** the 7 December recommendation of two
databases linked by an id. Status: ticketed (#2711, spec #2712, #2724, #2742);
PR #2899 open (roadmap#982; reg 44, 46).

### OD-19 Voice data: copy, never delete, 8 December

> "we just want all of the data that's already been extracted ... to remain
> there and active so then we can transfer it across"

Every existing voice answer stays untouched and active until copied to that
client in Ops Astro. The copy never changes the source. Voice data is removed
only on a later explicit yes. Consent receipts are copied read-only; voice
packs and their review history are copied. Status: ticketed (#2738, #2743,
#2938); PR #2939 open; retiring the voice project waits on his go (#2917)
(reg 46a, 46e).

### OD-20 Voice app parity, 8 December

> "i'm fine for it to be manual for the time being and then eventually we'll
> switch it over to an automated system"

Client uploads (References) as now. The question set stays revisable as
versioned releases; a teammate moves a client to a new version by hand. Voice
pack generation stays manual, run by the team from the answers; automated
generation is later. Clients cannot delete themselves. Status: ticketed
(#2735, #2736, #2739, #2740, #2741, #2744); automated generation has no ticket
(reg 46b, 46e).

### OD-21 Agents and client content, 8 and 10 December

> "if a client has marked that an agent can interact with their content for
> sure definitely that's the whole point"

Agents may open a client's files and voice packs only where the client has
said AI may work with their content. Agents read the client hub as a short
index, then only the piece needed; the Xero id is never handed over. Status:
ticketed (#2748, #2935) (reg 46e; roadmap#987).

### OD-22 Client documents live in Docs, 10 December

Each client gets a Docs folder. The voice pack and onboarding go in as pages
split by section. The client's sample grading and sign-off move to the later
client review stage. Status: ticketed (#2930, #2934); PR #2943 open
(roadmap#987).

### OD-23 Scaling Roadmap later, as a lead magnet, 8 December

> "the scaling roadmap was gonna be my lead magnet"

Not rebuilt as its own form now; website form answers go on the client
record, not into leads. Status: ticketed for later (#2747) (reg 46e).

### OD-24 Files in Cloudflare R2, 9 December

> "Let's go with cloudflare and we can delete the Hubs one."

Ops Astro gets its own private R2 bucket per installation (the small storage
cost is approved). The owner makes the production key himself, scoped to that
bucket, so no agent can mint keys. The Hub's review media is copied in and
checked; the Hub's storage is removed only after the copy is proved, on his
final yes. Status: ticketed (#2045, #2127, #2735, #2736, #2769, #2770); built
in part (#2123, #2799, #2909) (reg 46j, 46k).

### OD-25 What runs in the cloud and what runs on the M5, 10 December

> "if it's agent related then it's on the m five if it's pretty much anything
> else it should be happening in the cloud"

Agent work (model calls, the agent worker, scheduled automations, the website
runner, traces, the deploy wizard) runs on the M5. Everything else runs in the
cloud: login jobs, invitation and password mail (hosted in Supabase with
retries), the alert forwarder, backups and purges. The first-password and
login jobs use one Supabase Edge Function holding the service key; the M5 is
never the production backstop. Client logins stay off until this lands.
**Supersedes** #2880 as written (carry the password set to the M5). Status:
plan ticketed (#2907); #2880 held for rework; #2882 built (reg 47h, 47i).

### OD-26 Backups, 10 December

> "we are on the pro plan"

Production's database is covered by Supabase's daily backups, kept seven
days; the M5 backup is not restarted. Files in R2 are not in those backups,
so the plan says how they are kept. Point-in-time recovery is a priced option
needing his yes. Avoid deploys in the provider's 16 December maintenance
window. Status: ticketed (#2907).

### OD-27 Mail through Resend, 7 December

Resend is the mail provider, on the free plan; a paid plan needs his yes. The
owner sets up the account and domain. Status: ticketed (#1549); built in part
(#1582) (reg 22, 46).

### OD-28 Supabase Data API and sign-up off, 8 December

On 8 December, the owner authorised switching off the Data API's public
schema and open sign-up on production (reg 39). Completion was not recorded;
this is a decision record, not evidence that either switch was changed.

**Data API direction superseded, 11 December 2026**: the owner said to keep
the Data API available and harden it, patching its access holes instead of
switching it off (reg 48a; `NATHAN-MORNING-1211.md`, Q9). This replaces the
Data API switch-off direction only. Status: no ticket recorded here; the
original sign-up decision's completion remains unrecorded.

### OD-29 First-client gate: the OAIC opt-in item removed, 8 December

> "Because I'm not required by law ... I'll take it away."

Removed from the gate under the small-business exemption. **Supersedes** reg
45's reading ("deferred"). Status: built (#2713).

### OD-30 First-client gate: alerts and model training, 8 December

> "notifications will eventually be in the app but email is fine for now"

The phone-alerts item is proved by the email alert arriving on his phone;
in-app push is later. Model training is believed off on every account; dated
proof is still to collect. Status: gate tracked in #1554; in-app push and the
training proof have no ticket (reg 46d).

### OD-31 Legal documents reused and published, 10 December

> "i've already read over those ones and those seemed good to me so you can
> use those again"

The privacy policy and data-handling statement he read are reused, with any
amendments listed to him. Policy 2.1 names OpenRouter, the ChatGPT plan path
and GitHub (through the site runner). Publish in Ops Astro now, and the public
privacy page moves to 2.1 in the same sitting, before client logins switch on.
Status: ticketed (#2728, #2762; roadmap#985) (reg 46, 47j, 47q).

### OD-32 A refused audit row keeps field names, never values, 10 December

Status: ticketed (#2862); PR #2921 open (reg 47q).

### OD-33 The staging database is kept for now, 10 December

Kept; what still uses it is checked after the deploy, and any removal comes
back for his go. Status: no own ticket (noted beside #2917) (reg 47j).

### OD-34 Tasks: service category chips, 10 December

> "one of the things that we're missing from the task system is the tagging"

The Hub mockup's nine service categories (Admin, Branding, Content, Dev and
Integrations, Paid Ads, Reporting, SEO, Videography, Website Edits) as a chip
row on Tasks; each task carries a category and the chips filter, several at
once. All tasks, Review and the rest of the top bar stay. Status: ticketed
(#2945).

### OD-35 The full task page: concept D, 10 December

> "that looks way better i love that"

The full task page is a split page: the task on the left laid out as the task
side panel lays it out, the conversation on the right, sticky, starting at 30%
width and resized with the app's sidebar grip, with Start timer, log box and
Log on one line above it. A read-only activity log (taken from concept A)
shows what was done, by whom and when. The description is rich text. The
header menu has Archive and Delete. Ops Astro components only, no new design
elements. It supersedes the Hub mockup's task page for this screen only.
**Superseded on the way**: revision 5 (T1, T2) and concepts A, B and C, kept
as [rejected options](plan/owner-record-2026-12.md#mockups). Deferred behind
CRM and onboarding on 10 December evening. Status: no build ticket. Mockup:
`designs/task-page-d/` (added in its own pull request).

### OD-36 One shared rich text editor, 10 December

> "let's do like the proper build at once sort of scenario"

One editor and read-only renderer, built once: headings (Normal, H1, H2, H3),
bold, lists, links, underline, quote, with safe storage and display. First the
task description, then client Docs, Docs and knowledge, CRM docs and chat.
Deferred behind CRM and onboarding. Status: no ticket. Spec:
`designs/rich-text-editor/` (added in its own pull request).

### OD-37 Team chat like Slack, 10 December

> "if i would essentially give you a screenshot from slack and we were to
> implement something like this as a chat feature between team members"

Chat page with a sidebar of Channels and Direct messages, a message pane and
a composer; open channels anyone on the team can join; a task mentioned in
chat opens in a right-hand pop-out. Agent conversations are listed in the
sidebar like direct messages, after #1483 is fixed. Pinned section, custom
sections and a row menu, private to each person. Agents working in chat and
text styling are later. Concept A was picked; concept B was not. Status: no
build ticket; #1483 open. Mockup: `designs/chat-a/` (added in its own pull
request); [chat-b](../designs/chat-b/README.md) rejected.

## Fast gate replaces full CI, 28 October 2026

Nathan's decision, 28 Oct 2026, a reduction of a check's tier that is his
to make. Full CI no longer gates a merge. Every piece passes the fast gate
on its exact head instead: typecheck, lint, gitleaks with
`.gitleaks.toml`, every migration applied in order on a fresh database
(refusing a duplicate migration, or a new one dated at or below main's
newest), and the unit tests for the files it changes. Its commit status
`fast gate` and `DCO` are main's required checks, and Sol's approval of
that exact head stays the merge condition; an update onto main whose
`git range-diff` against the approved head is identical carries that
approval. The merge rule in the 28 September amendment is unchanged: the
required checks named here are the ones it means.

## Hermes Agent in the side panel, 28 October 2026

Owner decision, 28 October 2026 (LaunchAstro/hermes-agent#3, #2270). Hermes
Agent, the owner's own agent on the M5, is a model the side panel offers to
the people `OPS_HERMES_PEOPLE` lists, never on a client's task. It may act on
the M5 with its own tools, for the owner's own chats only. This is an
exception to the panel's tools-off rule for this one provider; every other
model keeps it. Ops Astro never acts on a reply, and Hermes Agent is sent
only the conversation's own words ([HERMES.md](local/HERMES.md)).

## Run outcome contract, 18 October 2026

Decision `B2-1623`. Accepted by the owner, 18 Oct 2026, REGISTER 9, with
the director. It records the accepted #1623 design, revision 3 (SHA256
`791901f0`), and its four-piece split plan (`cc9e8a4d`), as cited by the build
plan #1655 revision 2, with the director's rulings of 14 October 2026 on TEST
F5 (`b818274e`) and on the design's third round (`816536dc`). Its other
sources are roadmap#921, the owner's seven-outcome ruling RELAY1623D11222 and
FINDINGS.

**Stack.** The agent loop runs on LangChain `createAgent` over LangGraph at
exact pins: `langchain` 1.5.16, `@langchain/core` 1.2.17,
`@langchain/langgraph` 1.4.21 (held to one copy by an override) and
`langsmith` 0.9.0 as a dependency only. No package is installed before
2026-10-15T13:46Z, and every resolved transitive must be at least seven days
old. No provider package (`openai`, `@anthropic-ai/*`, or any `@langchain/*`
outside core and LangGraph's own) enters the lockfile or the import graph.
Conversation state is `MemorySaver` only, per process. There is no saved
pause, checkpoint store or framework interrupt; approvals, budget, custody and
the run record stay our own.

**Tracing.** No content leaves through framework tracing. The agent refuses
`TRACING_NOT_ALLOWED` when any LangSmith or LangChain tracing or verbose
variable is set, when tracing is enabled or a trace context is inherited, or
when a caller passes callbacks or `verbose` or sets them on the model itself.
It runs each compute step in a
fresh context store, so no inherited configure hook can install a handler.
Diagnostics go to self-hosted Langfuse through the no-content exporter (#1622),
kept apart from framework callbacks.

**Eight outcomes.** Every attempt that stops ends in exactly one outcome,
`success`, `budget_wait`, `call_limit`, `cancelled`, `lease_lost`,
`unknown_provider_outcome`, `waiting_plan_allowance` or `plan_unavailable`,
with one typed end code. There is no free-text code. The eighth,
`plan_unavailable`, is the owner's ruling of 19 October 2026 (register 107):
the ChatGPT plan answering 503 ends the run there, with no retry, and a person
restarts the task.

| Outcome                    | End codes                                                                                                                                                                                                                                                |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `success`                  | `COMPLETED`                                                                                                                                                                                                                                              |
| `budget_wait`              | `BUDGET_UNAVAILABLE`                                                                                                                                                                                                                                     |
| `call_limit`               | `CALL_LIMIT_REACHED`                                                                                                                                                                                                                                     |
| `cancelled`, person        | `TASK_CANCELLED`, `PLAN_SUPERSEDED`, `DECISION_STALE`, `AUTHORITY_LOST`                                                                                                                                                                                  |
| `cancelled`, broker        | `OPERATION_NOT_CATALOGUED`, `EFFECT_NOT_RECONCILABLE`, `LOCAL_MODEL_REQUIRED`, `CLIENT_MODEL_USE_OFF`, `SOURCE_UNREADABLE`, `RATE_LIMITED`, `COPY_NOT_REGISTERED`, `CARRIAGE_UNAVAILABLE`, `PROMPT_TOO_LARGE`, `CUSTODY_NOT_ADMITTED` and the turn codes |
| `cancelled`, provider      | `PROVIDER_NOTHING_HAPPENED`, `SUBSCRIPTION_SIGN_IN_NEEDED`, `SUBSCRIPTION_REFRESH_FAILED`, `SUBSCRIPTION_STORE_FAILED`                                                                                                                                   |
| `cancelled`, door          | `SCOPE_NOT_GRANTED`, `GATE_SHUT`, `DELEGATION_EXCLUDES_OPERATION`, `OPERATION_ID_REUSED`                                                                                                                                                                 |
| `cancelled`, worker        | `TOOL_NOT_CATALOGUED`, `TOOL_REFUSED`, `TURN_MALFORMED`, `TRACING_NOT_ALLOWED`, `DEFINITION_MISMATCH`                                                                                                                                                    |
| `lease_lost`               | `LEASE_EXPIRED`, `LEASE_NOT_OWNED`                                                                                                                                                                                                                       |
| `unknown_provider_outcome` | `LIABILITY_UNKNOWN`, `OPEN_CALL_AT_STOP`, `ANSWER_LOST`, `STILL_ANSWERING`                                                                                                                                                                               |
| `waiting_plan_allowance`   | `LOCAL_PLAN_LIMIT`, `SUBSCRIPTION_PLAN_ALLOWANCE`                                                                                                                                                                                                        |
| `plan_unavailable`         | `SUBSCRIPTION_PLAN_UNAVAILABLE`                                                                                                                                                                                                                          |

The turn codes (`TURN_ORDINAL_STALE`, `TURN_MALFORMED`, `PROVENANCE_UNBOUND`)
arrive with the turn in #1623's third piece. One total function, `outcomeOf`,
turns a stop signal into its outcome and code; a new code fails typecheck until
it has a row.

- **A refusal is `cancelled`** with its own code. A person's cancel and a
  refusal share the outcome, never a code.
- **Unknown stays unknown.** Once a provider call may have been sent, an
  uncertain end is `unknown_provider_outcome`; nothing is charged, retried or
  settled on a guess. A released call counts as nothing happening only for a
  reason the operation declares; any other reason is `LIABILITY_UNKNOWN` with
  the maximum held. Only an explicit `LOCAL_PLAN_LIMIT` or the plan's own
  `SUBSCRIPTION_PLAN_ALLOWANCE` is plan allowance, never a bare rate answer;
  each of the plan's codes counts only where its operation declares it
  (`CHATGPT_PLAN_NOTHING_HAPPENED`). There is no retry and no saved pause; a fresh
  attempt is the existing `task.restart`.
- **The wait before a person can answer.** A stop at an unknown settlement ends
  the attempt at once, but its hold becomes `liability_unknown` only at the
  next recovery pass, which the server runs on its own sweep or as requests
  come in; only a provider drop is classified at the settlement. Until then
  `budget.record_outcome` and `budget.write_off` are refused
  `LIABILITY_NOT_UNKNOWN`, the money held whole, and the refusal says the hold
  is not classified yet and to read the task again after the pass.
- **The transaction that stops the work writes the outcome**, inside the
  same transaction that retires the work, never later by a worker whose
  authority it retired. The budget stop is #1614's single locked stop
  operation, never a second transition. When that operation ends a run past
  its consolidated third ask, the attempt it stopped still records `budget_wait`
  / `BUDGET_UNAVAILABLE`; the run's `cancelled` state and the alert to a
  person say that it ended. A worker reports what only it can see
  through `run.end`, which keeps live-lease authority and never releases or
  settles a hold on the worker's word.
- **Every reserve stop, not only `run.end`,** re-checks the worker's session
  after its last lock wait, before it writes. A session ended during the wait
  gets the session refusal, and nothing is committed.
- **An open call wins.** If any of the attempt's calls is dispatched or of
  unknown liability when a stop commits, the outcome is
  `unknown_provider_outcome` and the intended code is kept as the stop cause.
  Unsent holds are released; a dispatched call keeps its liability and its
  late answer still settles.
- **Only success hands work back** for review. Success is refused with an
  outcome already recorded, a call still open, or a step-level unknown.
- **The record.** `run_outcomes` holds one row per attempt: business,
  attempt, planned run, outcome, end code, stop cause, agent version, when and
  by whom. The first writer wins by its key; the row is never updated or
  deleted by any role; its facts come from the attempt and lease, never from a
  caller's operands; row security scopes it by business. It sits beside the
  existing attempt and audit rows, which keep their meaning: an attempt's
  `outcome` (`completed`, `failed`, `abandoned`, `unknown`) and state still
  record its accounting, and the outcome records why the work stopped. A later
  settlement changes the ledger, never the outcome.
- **The read.** The stored outcome and end code are returned on the existing
  task execution read, so the task needs no new read to show them.
- **TEST F5** for #1623 is stop, restart, then claim and apply once: with the
  API stopped nothing is claimed or applied, and the receipt after the restart
  cites the Launch decision. Work continuing while the whole API is down is a
  later item, outside #1623.

## Projects and Tasks visual reference, 12 October 2026

Decision `R20261012`. Nathan makes the running Hub mockup the canonical
layout and typography reference for Projects, Tasks, their Team and Agent
views, and the Notifications, Agent, Clients and Projects dock panels. Data
and licensed icon shapes may differ. Match the reference's intentional font
sizes, weights, line heights and spacing using the existing measured-type
exception mechanism; the older snapped scale does not override this ruling.
Use shared styles and controls, custom dropdowns, inline `@` suggestions and
hover or focus callouts. Remove Settings from the shipped dock registration;
its full page and frozen stored identifier remain. Retain real operation,
ownership and authority behaviour. The director owns integration and merging.
Implementation and verification details are in [visual parity](../VISUAL-PARITY.md).

**Amended 10 December 2026**: the full task page follows concept D, not the
Hub mockup ([OD-35](#od-35-the-full-task-page-concept-d-10-december)); the
reference is extended to the client screens
([OD-16](#od-16-the-client-system-follows-the-hub-mockup-10-december)).

## A dormant launcher identity grants a Launch nothing, 12 October 2026

Owner decision on #804 (its F4, comment 6125140111). A Launch draws on its
delegating person's grants and on those of the acting identity it was minted
on. A grant on that identity counts only while the identity is active:
dormant means inactive. A Launch backed only by a dormant launcher identity
is refused `DELEGATION_NARROWED`, the Access preview shows it with nothing,
and a write that asks again after its last lock wait is refused by a
deactivation that committed during that wait. The person's own grants are
unaffected. Built in #1499 (`delegatingSubjects`, `effectiveGrants`).

## Single-operator Launch, 18 October 2026

Decision `R5-S1-20261018`, R5 in
[Spec: Agents work a task (runs)](https://github.com/LaunchAstro/ops-astro/issues/1655),
recording seam S1 as the director settled it on 14 October 2026. Nathan
accepted it on 18 October 2026, including his own hand-typed request, Astra's
review before the first self-approval and the revert ask (owner questions a, c
and d; the round register, items 10, 11 and 13).

- An operator is an active member of the business in a staff role (owner,
  administrator or member): the people who may be the configured approver.
- Single-operator mode is a business setting, `single_operator_mode`, off by
  default, set by `settings.set_single_operator` under `settings:manage`.
  Turning it on is refused unless the business has exactly one operator.
  A membership change that leaves the business without exactly one operator
  (a second added, or the last ended) turns it off in the same transaction,
  whatever wrote the membership.
- While it is on, the configured approver may approve a live correction they
  requested themselves, or one their own agent requested. This covers the
  owner's own hand-typed request too, not only the agent's. The decision
  re-reads the mode and the operator count under its lock, so a second
  operator added while it waits is seen and the approval refused with nothing
  written. Like any approval, it lands only while the site runner checked the
  page within the last 60 seconds (#1693).
- The business's first such approval also needs Astra's review recorded on
  the correction, bound to its exact version digest and approving it; the
  latest review of that version is the one that counts. The
  owner records it with `live_correction.record_review`, carrying Astra's
  saved review and the digest, which the server checks against the stored
  version (owner question c, the recommended answer). The review is recorded
  only on a version the site runner checked within the last 60 seconds, so a
  refused review never admits the approval (#2063). The server refuses
  without it; hiding the button is not the control.
- Every such approval is marked as a single-operator self-approval on the
  correction's decision, which is never rewritten. The decision is the
  correction's durable record, and its receipts are read with it. An agent
  run's own event record is not written here.
- The storage admits a decision by the requester only on a row carrying that
  mark, and the command writes the mark only after its checks pass. With the
  mode off, self-approval is refused as before, and another configured
  approver decides as today.
- The owner may also ask to revert a correction they requested, under the
  same mark (owner question a, the recommended answer). A forward revert by
  hand stays the fallback.

## Independent revision self-approval, 10 December 2026

Director 49e, D2532-1 and D2532-2, relayed in DIRANS0726 for
[#2532](https://github.com/LaunchAstro/ops-astro/issues/2532), require an
independent agent review before every new revision self-approval. A person-entered
review remains a note or refusal and cannot unlock approval. Existing decisions
remain unchanged.

Astra means a dedicated review-purpose delegation with `review:write`, using a
different agent actor and a different delegation from the revision author. This
makes no provider or model attestation claim. LADDER-2532 limits this build to an
authenticated external agent receiving review input through the approved task
payload; built-in generation is [#3105](https://github.com/LaunchAstro/ops-astro/issues/3105).
See the [independent revision review workflow](local/INDEPENDENT-REVISION-REVIEW.md).
The live-correction R5 policy above is unchanged.

## Own-business site, 18 October 2026

Decision `R6-S2-20261018`, the first part of R6 in
[Spec: Agents work a task (runs)](https://github.com/LaunchAstro/ops-astro/issues/1655),
recording seam S2 as the director settled it on 14 October 2026. Nathan
accepted it on 18 October 2026 (owner question d; the round register, items
10, 11 and 13).

- A business's own site is bound to the business itself, not to a party. It
  is the business's one site row with no party. A client's site stays bound
  to that client.
- No party record is the business. A client can never take the business's
  own identity, and no label on a client admits anything; the storage
  refuses a client whose identity is the business's.
- A task with no client may request a live correction only on a page of its
  own business's site. A task with a client may request one only on a page of
  that client's site. Any other pairing stores nothing. The task's client is
  read in the request's own statement, after its lock wait, so a client set
  on the task while the request waits is seen and refused.
- A correction on the business's own site carries no party. Only a
  business-wide grant reaches it; a grant scoped to a client never does.
- The proposal reads the correction's site through the same binding.
- Admitting own-business work on a subscription route, judged by the task's
  source, is the second part of R6 (#1699). Client-party work never gains
  plan eligibility. The broker reads the run's task's client and source after
  its last lock wait at admission, and again at custody's handoff. An agent
  asks on the business's own site only while its task is still the owner's
  own work, read after the request's lock wait by the broker's own reader
  (`CORRECTION_NOT_OWN_WORK`). A replay of that request holds the task from
  before its audit-chain wait, its last, reads it again after that wait, and
  a refusal takes the replay's audit event back (#1877).

## Selected foundation

| Area                   | Decision                                                      | Proof still required                                             |
| ---------------------- | ------------------------------------------------------------- | ---------------------------------------------------------------- |
| Application            | TypeScript, React, Vite, and Hono                             | First real product slice                                         |
| Operational store      | Organisation-owned Supabase/Postgres                          | Schema, migrations, access and recovery tests                    |
| Login                  | Supabase Auth behind the product's own permissions contract   | Adapter and exit test to a named alternative                     |
| Records                | Fixed typed slots; tasks are a built-in record type           | Field inventory, slot sizing, backfill and query tests           |
| Knowledge              | Postgres is canonical; exports are projections                | Rich-document body format and safe edit contract                 |
| Diagnostics            | Langfuse selected, optional per installation                  | Pinned profile, licence, access, lifecycle, and trace delivery   |
| Data design            | Separate ClickHouse roles for Langfuse and business analytics | Ownership, mapping, isolation, lifecycle, and deployment profile |
| Development            | Matt Pocock build loop; Pstack standards within it            | Complete hosted rehearsal before product code                    |
| Shared UI and registry | One design system and typed capability contract               | Transfer and independent discovery checks from the first slice   |

The detailed decisions are indexed in [ADRs](adr/README.md). As of 8 September
2026, all product components remained unbuilt in this foundation; the dated
paragraph below records the integrated head. LangChain and LangGraph are
selected for the agent loop at the pins in the run outcome contract above (decision
`B2-1623`); Deep Agents and Langflow remain unselected. No new framework is
required to publish the foundation or prove a deterministic local task flow.

### State at the integrated head, 23 September 2026

The paragraph above describes the foundation as it stood on 8 September. Since
then a local task slice has been built against these decisions: records, the
authority model, a bounded runtime, an HTTP API, a command line and a web
application are in the tree with tests, and a person can sign in, create a
task, assign it, change its state and reload it against a real local Postgres.
[The local slice](local/README.md) describes what exists, what proves it
and what it does not do. Read it before any statement here about what is
built. This paragraph records state, not a new decision. Every decision above
stands unchanged and the proof column is still owed. No review of the
integrated head has been recorded, so nothing in the slice is accepted.

## Current domain and behaviour decisions

| ID  | Confirmed requirement                                                                                                                                                                                     |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| C01 | Mobile remains on the roadmap. A smaller companion and its implementation are deferred.                                                                                                                   |
| C02 | One enduring person identity within each business links changing roles and histories. Removing a login preserves the person's records. Names or email alone must not silently merge confidential records. |
| C03 | Groups and individuals receive explicit resource and action permissions. Clearance and team membership alone are insufficient.                                                                            |
| C04 | Organisation administrators may appoint collection managers with bounded authority over assigned collections.                                                                                             |
| C05 | Break-glass means heightened review for high-consequence actions. It grants no emergency account or permission bypass.                                                                                    |
| C06 | The graph explains tasks, runs, dependencies, proposals, reviews, revisions, and outcomes. It is not an executable canvas or graph database decision.                                                     |
| C07 | Mentions and assigned work route review requests. Routing, assignment, and task completion do not grant authority or constitute a decision.                                                               |
| C08 | Request Changes allows bounded revision within the approved scope and budget. Extra cost, access, or scope waits for new approval. Reject stops work pending an authorised restart or redirection.        |
| C09 | Amendments retain plans, attempts, decisions, costs, and valid completed work. Changed dependencies and effects receive renewed review.                                                                   |
| C10 | Operators have explicit recorded operating and recovery powers. Account ownership remains with the organisation.                                                                                          |
| C11 | Attachment preview, download, and API retrieval check current permission. Copies in prompts, outputs, logs, checkpoints, and traces require their own controls.                                           |
| C12 | Include both ClickHouse roles in the initial data design. Keep business analytics separate from Langfuse's internal schema and credentials.                                                               |
| C13 | Characterise existing behaviour and selectively keep, adapt, redesign, or drop each module. File copying and language conversion do not prove acceptance.                                                 |
| C14 | Transferred capabilities require behavioural tests, debugging, independent model review, Copilot review, and retesting at the actual revision. Protected-component conformance proofs remain.             |
| C15 | Group implementation, necessary corrections, and evidence into useful deliverables. Routine status bookkeeping does not need separate pull requests.                                                      |
| C16 | Target a verified public foundation followed by a coherent local task demo. The exact publication/history procedure remains separate and cannot bypass signing, review, merge strategy, or size rules.    |
| C17 | Consolidate this baseline and supporting evidence before new implementation planning. Reopen decisions for named gaps, changed requirements, or contrary proof.                                           |

## Sequence and holds

The proposed roadmap is foundation, tasks and basic approval, agent work,
Docs, richer review, and CRM. No dates or fixed slice totals are established.
The [first task specification](plan/first-task.md) is the 8 September
product proposal. The slice that was built differs from it, and the
specification does not release its draft tickets.

The full build-loop rehearsal precedes product code. A green conformance
proof is required before merging changes to the eight protected components.
The sandbox's final contract must be approved after adversarial findings are
resolved and before implementation. [Contributing](../CONTRIBUTING.md) is the
canonical review and merge procedure.

**Amended 23 September 2026**: from the first product pull request after the
governance change that carries this amendment, an agent invokes each merge on
Nathan's credential. Its rule has no discretion: every required check green on
the head being merged. It notifies him after the merge, naming the pull
request and the merged revision. The production deploy, the five protected
parts (T1a, T1d1, T1d2, T1e and T1i), a reduction of any check's tier and the
sandbox's final contract stay his decision; the coherence waiver left this
list on 29 September 2026 (FU-400), when the size became reported, not
limited. Automatic merging stays disabled. Per
[ADR 0046](adr/0046-merge-mode-machine-proven-merges.md).

**Amended 28 September 2026** (CQ-13, on Nathan's line of that day). The merge
rule: an agent merges on Nathan's credential once every required check is
green on the head being merged; a change touching one of the eight protected
components merges only on that component's green conformance proof and
Nathan's acceptance; the production deploy is the one other human gate.
Pull requests stay under 250 commits, with no ruleset change. Identifier
resolution stays, tested, for its named callers MP-8-6 and C48; API-1's
command catalogue replaces capability-map discovery, which was not ported.

**Amended 29 September 2026** (API-1). `packages/core-wire/src/catalogue.ts`
answers what the first slice's capability-map discovery answered: which
commands a principal may call, and through which surface. That discovery is
replaced by the catalogue, not ported. The check `command parity` runs
`node scripts/command-parity.mjs --check` on every pull request; it is not in
the live ruleset's required checks (see `docs/plan/ruleset.md`).

**Amended 30 September 2026** (S0-5, its first part). Each catalogue row
carries the command's data effects (`packages/core-wire/src/data-effects.ts`):
the tables it writes with their scope, its intake, outside effects and
whether it admits an outside person. Its class (`invitation`, `client-data`
or `made-up-safe`) is derived from them, never set by hand. A command with
no entry does not compile, and each entry is proved against the rows its
fixture changes. The readiness check reads the class (S0-5, its second
part): a real-data installation refuses every `client-data` and `invitation`
command `GATE_SHUT` 409 while any of the eight gate items, two closing
lines (migration 0060; the privacy opt-in dropped by 20261208190000, #2713)
or item 3's procedure line (0071) is open, on the person and agent routes,
after authority and before the handler. The mode
and the items live in `ops` (migration 0058); the mode moves one way, from
made-up to real, only while every item is done. Recording an item and changing
the mode are commands under `operations:manage` in the business that operates
the installation (migration 0059); accepting a finding is not built yet.
`task.set_party` refuses `CLIENT_LOCKED` 409 once the task has content (its
history or a row naming it), under the task's row lock. A subtask, live or in
the trash, is content of its parent (ruled 1 October 2026, S0-5 over MP-4-4): a
parent with subtasks keeps its client and nothing moves down its subtree, and a
parent whose only subtask is in the trash keeps its client too, so the subtask
comes back from the trash on its parent's client. A task with no subtasks can
still be moved in one step, and 'duplicate without contents' is the path for
one that has them. A reparent reads the new parent's client under the parent's
row lock, so it cannot pass on a client the parent is losing. `task-subtasks`
names the rule.

No external engineer review, legal opinion, security assessment, hosted enforcement,
mailbox delivery, or service deployment is certified here. A public technical
evidence digest with adjudicated verdicts remains outstanding. The
[plan index](plan/README.md) distinguishes that work from the private archive.

## Historical synthetic literal decision, 10 October 2026

Decision `NATHAN-HISTORICAL-SYNTHETIC-20261010`. Nathan confirmed that the two
historical versions of `tests/web/mp-4-13-prefill-from-the-page.test.ts`
listed below contain synthetic, non-client fixtures and approved the scoped
exception. The affected blobs are `db23f253db62a8e7c457a17ef759ba7d2ae62387`
and `94a6774cc918c1020d92c2b4476dc0715b897d04`, bounded by historical main
`6b415ddb6f30e04e37d0b26436f0ddf72abea6e7`. PR #1095 already corrected the
current file. This decision permits only the exact path, blob and normalised
term tuples committed through the salted external receipt in
`scripts/gate/literal-history-approvals.sha256`.

Every inspected occurrence must be an ancestor of the fixed anchor. Every
selected outgoing tip must exclude both historical blobs. Reintroduction, a
different path, changed bytes or another term remains refused. The private
receipt and term digest stay outside Git. The full first-push range, normal
hooks, hashed and shape scans, public-content checks and merge requirements
remain in force. This decision neither permits client material nor treats
the earlier retained matches as clean history.

On 11 October 2026 Nathan corrected the description: the approved term in
those two blobs is a team member's first name, not a client and not a made-up
word. He ruled it harmless and asked for no history rewrite. The existing
receipt already covers it: the same path, the same two blobs and the same
term digest, so the registry is unchanged. A first push clears the literal
sweep only when the hook environment supplies the receipt through
`HUB_GATE_LITERAL_HISTORY_RECEIPT`, beside `HUB_GATE_TERMS`.
