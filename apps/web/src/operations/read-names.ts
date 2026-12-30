// SPDX-License-Identifier: AGPL-3.0-only
//
// The client's read names and the two types drawn from them. They live beside
// the typed client (`client.ts`), which re-exports them, so a caller keeps
// importing them from the client as before.

import type { CommandName } from '../../../../packages/core-wire/src/index.ts';

/**
 * The reads, named here as their own type.
 *
 * Every one of them is already a `CommandName`: `COMMAND_SURFACE` declares
 * them with `kind: 'read'`, and `OnSurface` below holds this list to the
 * surface's own names, so a misspelt or retired read fails to typecheck here.
 * What the surface's type cannot say is which names are reads, which is
 * why this list exists: `read()` takes only these and `mutate()` takes every
 * other name, and both derive their route through the one `pathOf`.
 *
 * It cannot drift from the server unnoticed: `tests/surfaces/read-names.test.ts`
 * holds that every name here is declared on `COMMAND_SURFACE` with
 * `kind: 'read'`, and that every read declared there is here. A name the server
 * declares as a write fails that case rather than reaching a route through the
 * wrong method. The names are an array and the union is read off it, so the
 * list the case walks is the list the type is made of rather than a copy of it
 * kept in step by hand.
 */
export const READ_NAMES = [
  // Wayfinder (WF-1, WF-2): the map's sections, its frontier and its fog, and
  // the maps a person may read.
  'map.view',
  'map.frontier',
  'map.list',
  'task.read',
  'task.board',
  'person.list',
  'task.mentionable',
  'team.list',
  'settings.read',
  'session.capabilities',
  'client.ai_permission',
  // The last two reads, which the client reached only through `mutate()` and
  // so with an operation identity a read does not carry (SPEC-ADJUDICATE (b)).
  // The same permission applies as on the API and the command line: the
  // server's `reads/dispatch.ts` asks it, not this list.
  'task.queue',
  'preset.plan',
  // A task's runs and their progress events (T2a).
  'task.execution',
  // What an observed effect came from (T2c2); the task page draws it in T2g.
  'task.receipt',
  // Custody's rows as set or not set (C31).
  'secret.list',
  // Connections & signal: the fleet (MP-14-7a), then grants, tripwires and
  // the night round (MP-14-8).
  'connection.fleet',
  'connection.signal',
  // The per-client graduation region on the same page (MP-14-10a).
  'connection.graduation',
  // What agent runs cost: skill costing (MP-14-9) and the agents' cost log (MP-14-6).
  'finance.skill_costs',
  'finance.agent_costs',
  // The gates waiting on the caller's decision (MP-6-1).
  'gate.pending',
  // The deleted tasks the caller may restore (#2346).
  'task.bin',
  // A conversation at its address (AW-03).
  'conversation.read',
  // The caller's own conversations, for the tab row (MP-7-11).
  'conversation.list',
  // The drawer's planning allowance line (AW-04, U10).
  'conversation.allowance',
  // The models the drawer's picker offers (CS-7.30).
  'conversation.models',
  // Which runs read an instruction file, by digest: pre-review (AW-04).
  'definition.attribution',
  // The business's tag vocabulary, which the tag field suggests from (MP-4-11).
  'tag.list',
  // The reader's own to-dos, the Projects dock panel's list (MP-7-1).
  'task.todos',
  // The reader's own time entries in one week, the Projects page's My time tab (#2535).
  'time.mine',
  // Search over what the caller may read (C1); the ⌘K surface is C1b's.
  'task.search',
  // Who is signed in, for the person menu (C23).
  'session.person',
  // Which face the session is drawn in, asked at sign-in.
  'session.portal',
  // The caller's own preferences (MP-2-11a); MP-2-11 draws them.
  'preference.read',
  // The caller's own running timer (#636), so the bar can stop it anywhere.
  'time.running',
  // Who is timing what now, the owners' and admins' list on My time (#3660, Q77).
  'time.team',
  'agent.mine',
  // The activity ledger (MP-8-4), a read from the day it was declared.
  'task.ledger',
  // Settings ▸ Access (C32), under `access:manage` on the server.
  'access.read',
  'client.list',
  'client.board',
  // One client's record in its type's layout (#2642).
  'record.get',
  // A client's brand voice questionnaire (#2715).
  'questionnaire.get',
  'reference.list',
  'reference.sign_read',
  'questionnaire.handoff',
  // Where a client's voice pack stands, and the latest one (#4205).
  'voice_pack.get',
  // Every round of it with the client's review, for the team (#4209).
  'voice_pack.feedback',
  // What publishing its edited Docs page would change (#4234).
  'voice_pack.page',
  // A client's login state, under `access:share` at that client on the server.
  'client_login.get',
  // The messages a form outside the app sent about a client (#3342).
  'enquiry.list',
  // Forms made in the app and shown on a website (#4204).
  'form.list',
  'form.get',
  // A client's onboarding and its steps (#4201).
  'onboarding.read',
  // The business's services, the list a client's services card picks from (#2703).
  'service.list',
  // The business's client tags, the list a client's tag box offers.
  'client_tag.list',
  // Settings ▸ Access's agent credentials (#1837): the caller's own under
  // `credential:write`, every person's under `access:manage`, on the server.
  'credential.list',
  // The operations view (C55), under `operations:read` on the server.
  'operations.read',
  // The breach drill's notices (C81), under `privacy:manage` on the server.
  'privacy.draft_breach_notices',
  // The caller's own inbox and owed count (INB-1d), the same read the API and
  // the command line serve; the working minimum draws them in INB-1g.
  'inbox.read',
  'inbox.count',
  // The caller's own tasks where a message waits (#4058), drawn in the sidebar.
  'task.unread',
  // The caller's team conversations and one conversation's messages (C71-D),
  // membership-filtered on the server; the Team panel draws them in C71's web piece.
  'chat.channels',
  'chat.conversations',
  'chat.messages',
  // Items no path reaches (INB-1e), for `operations:read`; the operations view
  // (C55) draws them.
  'inbox.unattended',
  // A task's runs' trace (AW-13 readers), for `operations:read`.
  'trace.read',
  // One live correction's decision, read again for its card (C80).
  'live_correction.read',
  // The business's corrections and one correction's receipts, for the card after a reload (#1694).
  'live_correction.list',
  'live_correction.receipts',
  // One review with its revisions and captures (C35), under any grant on the server.
  'review.read',
  // The business's reviews the reader's grant covers, for Projects > Reviews (MP-8-1).
  'review.list',
  // One landed capture's picture bytes (C35), under the same grant as its review.
  'review.picture',
  // The business's folder tree and one page (#2493), under `docs:read` on the server.
  'docs.tree',
  'docs.page',
  // The business's team invitations (C39-T), under `access:share` on the server.
  'invitation.list',
  // The Workflow triggers registry (C33), under `settings:read` on the server.
  'automation.registry',
  // One activation's history (#1741), opened from its Workflow triggers row.
  'automation.history',
] as const;

/**
 * Holds `READ_NAMES` to the surface's own names: a name here that is not a
 * `CommandName` fails the constraint and `ReadName` does not typecheck. It is a
 * constraint rather than `satisfies` on the array because `isolatedDeclarations`
 * refuses an `as const satisfies` export without its type written out in full.
 */
type OnSurface<Names extends readonly CommandName[]> = Names;

export type ReadName = OnSurface<typeof READ_NAMES>[number];

/**
 * What `mutate()` takes: any surface name not known to be a read. A read
 * reached through `mutate()` would carry an operation identity it does not
 * take, so a name typed as a read is refused where it is written. A caller
 * holding a plain `CommandName` still compiles, because the tuple keeps the
 * check from distributing over the union; which half such a name is in is
 * something only the running caller knows.
 */
export type NotARead<Name extends CommandName> = [Name] extends [ReadName] ? never : Name;

/**
 * The person's own account routes (C58) the browser calls, at `/account/<route>`
 * on the person prefix. They are not surface operations: the body is always
 * empty and the server takes the person and this session from the credential,
 * so no caller can name another person, session or agent in one.
 */
export type AccountRoute = 'sessions/list' | 'sessions/end-others';
