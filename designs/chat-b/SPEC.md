# Team chat, concept B: work-first chat in the side panel

Build brief for ONE engineer lane. Mockup: `http://127.0.0.1:8794/b/` (this folder). Code read at `ops-astro` main `f29297c22`.

## The idea
Chat is not a separate place. It lives in the dock's existing Team panel, beside whatever task, client or project is open: one compact list (Channels, then Direct messages, unread first), then the conversation in the same panel. A task named in a message draws a card whose status and assignee change in place. A channel can be tied to a client and shows that client's open tasks. The same screen at `/team` is the full page (list left, conversation right). No threads: a reply quotes.

## What already exists (verified in code)
- Direct and group conversations, members, read markers, unread, rename, add/remove, leave, failed-send retry: `packages/core-records/src/team/{conversations,groups,members}.ts`, commands `chat.*` in `packages/core-commands/src/commands/{chat,chat-groups,chat-handlers}.ts`, reads in `reads/chat.ts`.
- The Team panel is already a dock panel AND a page (`apps/web/src/panels.ts` id `team`, `routes.ts` `/team`, `screens/Team.tsx`). UI: `packages/ui/src/surfaces/Team.tsx`, `TeamStrip.tsx`, `TeamGroups.tsx`, `TeamGroupForms.tsx`, `TeamConversation.tsx`, `state/team.ts`, `styles/10-team.css`.
- The server already accepts `mentions` on `chat.send_direct` / `chat.send_group` and raises Inbox items; the web composer never sends them.
- `task.read` accepts a task key (`T-214`) as `recordId` and returns the task plus the business's states; `task.set_state`, `task.assign`, `task.search` exist.
- Messages are `task_comment` records; that type already has a `parent` field (reply target) that chat does not use yet.
- Not there today: open/joinable channels (a group needs a name and two or more teammates, and is invisible to non-members), any client link, quotes in chat, reactions.

## Scope
**In:** the list/conversation layout in the panel and full page; channels (open or private) with optional client link; task cards with in-place status and assignee; `#` task and `@` person pickers; quote-reply; four fixed reactions.
**Out:** agents in chat, rich text and formatting, attachments, threads, switching on instant updates (#1277 stays off: 30-second checks), search, edit/delete of messages, editing a channel's link after creation, showing history from before you joined.

## Build order, with a cut line
Build top to bottom. Stop at two hours; anything unbuilt becomes a ticket.

| Slice | What | Server | Estimate |
|---|---|---|---|
| **1 (the two-hour lane)** | New panel layout, Channels/DMs list unread first, full-page two columns, task cards with in-place edits, `#`/`@` pickers | None. No migration, no new operation | 2 to 3 h |
| 2 | Open channels (create, browse, join), client link and header, quote-reply | 1 migration (two field rows), 2 new operations, 4 changed | about 3 h |
| 3 | Reactions (Got it, Agree, Looking, Thanks) | 1 new table, 1 new command | about 2 h |

Everything in the mockup is 7 to 8 hours. Slice 1 alone delivers "roughly there and more usable": existing groups simply read as channels.

## Screens and components
| Change | File |
|---|---|
| `TeamPanel`: replace strip + group list + conversation stack with one view at a time (list, or conversation with a back arrow); `layout: 'panel' \| 'page'` prop, page = list and conversation side by side | `packages/ui/src/surfaces/Team.tsx` |
| Channel rows (`#name`, last-message preview, unread number, Client/Private chip); head shows "n people" opening the existing rename/members/leave | `surfaces/TeamGroups.tsx`, `TeamGroupForms.tsx` |
| Faces strip becomes Direct-message rows (face, name, Away chip, preview); the reader's own availability control stays at the list foot | `surfaces/TeamStrip.tsx`, `TeamAvailability.tsx` |
| Message: mentions, task cards, (slice 2) quote block, (slice 3) reactions. Composer: textarea, Enter sends, `#` and `@` pickers. `useBox` and `UnsentList` untouched | `surfaces/TeamConversation.tsx` |
| New: the task card (title, key, status select, assignee select); new: client header with open tasks | `surfaces/TeamTaskCard.tsx`, `surfaces/TeamChannelHead.tsx` (new) |
| Sorting (unread first, then newest), new fields on `GroupThread` / `TeamMessage` | `packages/ui/src/state/team.ts` |
| Styles, tokens only | `packages/ui/src/styles/10-team.css` |
| Pass layout, the dock task panel host and task reads into the screen | `apps/web/src/screens/Team.tsx`, `screen-registry.tsx` (`agency:team`, line 160) |
| New: read each task key once per conversation with `task.read`, cache it, send `task.set_state` / `task.assign` at the task's revision | `apps/web/src/screens/team/task-cards.ts` (new) |
| Send `mentions`; later `replyTo`, new commands | `screens/team/chat.ts`, `commands.ts`, `outbox.ts` |
| Tab label "Team" to "Chat" (the id `team` is frozen and stays) | `apps/web/src/panels.ts` |

## Data changes
**Slice 1: none.**
**Slice 2: one migration, field rows only.** Two new system fields on the existing `team_conversation` record type: `chat_open` (true = any staff member may find and join) and `chat_client` (a `public.clients` id). Add both to `CONVERSATION_SPINE` (`core-records/src/team/conversations.ts`, installed for new businesses by `tasks/install.ts:309`) and write their `field_defs` rows for installed businesses, copying `migrations/20261006074341_team_conversations.sql`. No new table, no new column, no backfill: every existing group stays private and unlinked. Confirm the free slot names before writing (the type uses `txt_1`-`txt_3`, `uuid_1`).
**Quote-reply: no data change.** It fills the comment type's existing `parent` field.
**Slice 3: one new table**, `team_message_reactions (business_id, message_id, person_id, kind)`, primary key on all four, with the same two row-level-security policies as `team_conversation_members`.
**Project link: not in this lane.** I found no project record: Projects-board rows are tasks. See Decisions.

## API changes
**Slice 1: none** (the web starts sending the `mentions` operand the server already reads).
**Slice 2:**
- `chat.start_group`: new optional `open` and `clientId`; when `open` is true `members` may be empty (today two or more are required).
- `chat.channels` (new read, staff, `chat:comment`): open channels of this business the reader is not in. Name, member count, client name. Never a message, never a private group.
- `chat.join` (new command, staff): adds the caller to an open channel through `lockGroup` + `changeGroupMembers`; anything not open answers NOT_FOUND.
- `chat.conversations`: each view gains `open` and `client`.
- `chat.send_direct` / `chat.send_group`: optional `replyTo` (a message of the same conversation the sender can read, else NOT_FOUND); `chat.messages` returns `replyTo`.
**Slice 3:** `chat.react { messageId, kind, on }`, members only; `chat.messages` returns each message's reactions.
Every new operation is registered in `core-wire` (`command-names.ts`, `surface.ts`, `write-operands-chat.ts` or `read-operands.ts`, `data-effects-chat.ts`, `views-chat.ts`), `core-commands` (`chat-handlers.ts` or `reads/catalogue.ts`), web `operations/read-names.ts`, and the acceptance tables (`tests/acceptance/role-case-chat-bodies.ts`, `audit-per-operation.test.ts`).

## Reused as is
Dock, panel registry and `/team` route; conversation locks, clocks and read markers; the outbox and retry (#1339); mention checks and Inbox items; the 30-second refresh; `task.read`, `task.search`, `task.set_state`, `task.assign` and their permission checks; `person.list` for the assignee choices; the dock task panel (`taskPanel.open`) for opening a card's task beside the chat.

## Acceptance checks Nathan can click
Slice 1:
1. Open any task. Click Chat on the right rail: Channels, then Direct messages, unread ones first with a number.
2. Click a channel: the conversation opens in the same panel with the task still visible. The back arrow returns to the list.
3. Type `#`, pick a task, send: a card appears with its title, status and assignee.
4. Change the status on the card: the task page behind shows it without a reload. A teammate sees it within 30 seconds.
5. Type `@`, pick a teammate, send: they get an Inbox notification.
6. Open `/team`: list on the left, conversation on the right. At phone width (400px): list, conversation, back, no sideways scrolling.
7. A message that failed to send still shows Resend and Discard.
Slice 2:
8. New channel "coastline-physio", tied to that client, open: its header names the client and counts open tasks.
9. Signed in as a second staff member: Browse lists it, Join works, and they see messages from that moment on.
10. Quote a message, send: the reply shows the quoted line; clicking it jumps to the original.
11. Signed in as a client user: no channels, nothing in Chat, even for the channel tied to their own business.
Slice 3:
12. React with one of the four; the count shows; clicking again removes it.

## Risks and guard rails
- **Channels never cross businesses.** Every query stays on `tx.businessId` under the existing restrictive tenancy policy. Add an isolation test beside `tests/api/c71-g-isolation.test.ts`: business A cannot list, join or read business B's channel, and B's id answers NOT_FOUND.
- **Client users never see internal channels.** Every chat handler starts with `isInternalReader` and members pass `allStaff`; the two new operations must do the same. A client link is a label, never a grant. Test it (check 11).
- **Open channels are the riskiest part.** Today nobody, owner included, can see a conversation they are not in. `chat.channels` is the first exception, so it returns only the name, member count and client name of channels explicitly marked open. Existing groups default to private.
- **Client names.** Staff whose grants do not reach a client must not learn its name from a channel: return `client: null` to them.
- **Inline task edits go through the task's own checks.** The chat stores only the key typed in the message. The card is drawn from the reader's own `task.read`; a task they cannot read stays plain text. Edits are `task.set_state` / `task.assign` sent at the task's revision, so a stale card is refused and re-read. No task write is added on the chat side.
- **Existing tests pin the current panel** (`tests/surfaces/c71-*-team-*.test.tsx`, `tests/visual/made-up-chat.ts`, `VISUAL-PARITY.md`) and files have a line cap: budget for updating them inside slice 1.
- **Cost of cards:** one `task.read` per distinct key per conversation, cached, at most three cards per message.

## Decisions for Nathan
1. **Joining a channel shows no earlier messages** (the existing rule for added members). Fine for the first version, or should open channels show their history? That is a separate, careful change.
2. **Project-tied channels:** is a "project" a parent task? If yes, the link is a small follow-up; if no, projects need defining first.
3. **Rename the rail tab from Team to Chat?** Assumed yes.
