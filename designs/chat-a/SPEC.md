# Team chat, concept A: build brief

**The idea.** Slack's shape, made Ops Astro's own, inside the app shell we already have. The left rail gains a Chat section (Channels, Direct messages). The page is the conversation. A task mentioned in a message is a chip that opens the existing task panel on the right.

**Mockup (the reference for look and behaviour):** http://127.0.0.1:8794/a/ (`mockups/chat-concepts/a/`). Its CSS class names are written to be lifted.

**One lane. Target two hours for part 1.** Part 2 (open channels, descriptions) is about 2 hours more and has its own gate. Part 3 (agent conversations in the sidebar) is separate, about 2 to 3 hours, and blocked on #1483. Part 4 (your own sidebar: pins, sections, mute, mark unread, archive, sort) is about 3 hours. Do each part only once the one before runs.

## What exists today (do not rebuild)

- Direct and group conversations are live: start, send, rename, add and remove members, leave, read markers, unread counts, failed-send retry. They are drawn in the Team panel at `/team` and in the dock, not as a chat page.
- A conversation is a record of type `team_conversation` (fields `chat_kind` = `direct` or `group`, `chat_name`, `chat_pair`, `chat_creator`). Members and read markers are the table `team_conversation_members`. A message is a `task_comment` record anchored to the conversation. Migration: `migrations/20261006074341_team_conversations.sql`.
- Server: `packages/core-commands/src/commands/chat.ts`, `chat-groups.ts`, `chat-handlers.ts`; reads in `packages/core-commands/src/reads/chat.ts`; storage in `packages/core-records/src/team/`; shapes in `packages/core-wire/src/views-chat.ts`, `write-operands-chat.ts`, `data-effects-chat.ts`, `surface.ts`.
- Web: `apps/web/src/screens/Team.tsx`, `apps/web/src/screens/team/chat.ts` (`useChat`), `outbox.ts`, `commands.ts`, `asked.ts`; drawn by `packages/ui/src/surfaces/Team*.tsx`.
- The send commands already accept `mentions` (people in the conversation) and raise an Inbox item. The web composer never sends them.

## Scope

**Part 1, in (two hours, web only, no server change, no migration):**
1. A Chat page at `/chat` with a Chat section in the rail.
2. Existing groups listed under Channels (lock icon: they are invite-only). Direct conversations under Direct messages, with unread.
3. The conversation: header, messages grouped by author, date dividers, a "New" line at the first unread, the existing unsent and retry list.
   The header is slim: `# name`, member avatars with a count, and its actions. It never shows the description. The feed's first row is the intro, seen when scrolled to the start: an icon (`#` in a square, a lock for invite-only), the name large, "This is the very beginning of #name", and Add people where the reader may manage it. The description with its Edit link and "Started by you on 9 December 2026" join the intro in part 2, because today's reads carry neither.
4. Hover bar with two actions: copy link, make a task.
5. Plain-text composer: Enter sends, Shift + Enter is a new line. `@` lists the conversation's people, `#` lists tasks.
6. Task chips in messages open the existing task panel. The chip sits inline in the line of text and its words are centred and never clipped: lift `.tchip` from the mockup (inline-flex, items centred, vertical-align middle, min-height 26px, line-height 1.4).
7. Create channel dialog that starts an invite-only channel (today's `chat.start_group`, which needs two or more teammates).

**Part 2, in (about 2 hours, server and web, security review required):** open channels that any staff member can find and join: Browse channels, Join, and "Everyone on the team" in the create dialog. Also the channel description, who started it and when, shown in the intro.

**Part 3 (separate, see its own section):** your own agent conversations listed in the sidebar.

**Part 4 (separate, see its own section):** each person arranges their own sidebar. Until then the rail is the plain three sections, sorted by recent activity.

**Out:** agents as members of a channel or direct message. A picker for the channel icon. Rich text and formatting. File attachments. Switching on instant updates (#1277): chat keeps its 30 second re-read. Reactions (they need a new table and a migration). Reply in a thread (the comment record has a `parent` field, but chat's send and read do not carry it). The "Task made from this message" line under a message. Search. Editing or deleting a message. The mockup draws reactions and threads to show where they go; leave both buttons off the hover bar and raise one ticket for each.

## Screens and components

| Piece | File | Work |
| --- | --- | --- |
| Route `/chat` | `apps/web/src/routes.ts`, `screen-registry.tsx`, `manifest.ts` (TABLE: `agency \| Chat`), `rail-glyphs.ts` | Add `agency:chat`, authenticated, no parameters. The open conversation is `?conversation=<id>`, as `/team` reads it today (`team/asked.ts`). |
| Chat screen | new `apps/web/src/screens/Chat.tsx` | Compose `team.list`, `useChat`, `useOutboxed` exactly as `Team.tsx` does. Pass `context.taskPanel` in from the registry. |
| Chat page surface | new `packages/ui/src/surfaces/ChatPage.tsx`, `ChatMessages.tsx`, `ChatComposer.tsx`; export from `packages/ui/src/index.ts` | Slim header, feed, composer. The intro is the feed's first row, never a block under the header. Reuse `Conversation`'s unsent list and `useBox` from `TeamConversation.tsx` (move, do not copy). Keep files small: the repo has line caps. |
| Styles | new `packages/ui/src/styles/10-chat.css`, imported in `packages/ui/src/index.ts` after `10-team.css` | Lift from the mockup's `styles.css`. Tokens only, no literal colours, radius 0. |
| Rail Chat section | `packages/ui/src/surfaces/Shell.tsx` (new optional prop `railExtra`), `apps/web/src/App.tsx`, new `apps/web/src/screens/team/chat-rail.tsx` | Rows link to `/chat?conversation=<id>`. Feed it from `chat.conversations` alone (the list read and its `board` follow in `chat.ts`), never per-conversation message reads. Staff on the agency face only. If the Shell change takes more than 20 minutes, draw the same list as the page's own left column and raise a ticket. |
| Mentions | `ChatComposer.tsx`; `apps/web/src/screens/team/outbox.ts`, `commands.ts` | People come from the conversation's `members`. Reuse `editedMentions` from `screens/task/mention-bindings.ts`. Carry `mentions` (person ids) through the outbox entry as an optional field and into `chat.send_direct` and `chat.send_group`. |
| Task autocomplete | `ChatComposer.tsx` | `#` calls the existing read `task.search { query }` and inserts `#T-48` as plain text. |
| Task chip | `ChatMessages.tsx` | A task key in a message body draws as a chip. Name and state come from `task.read`, at most one read per key per tab. A refused or missing key stays plain text. Press calls `taskPanel.open(key, 'open')` (`screens/task/panel-host.ts`). |
| Make a task | hover bar | A button with `data-new-task`, `data-new-task-title` (first 70 characters) and `data-new-task-label` ("Chat: #name"). The dock already opens a draft from any such button (`dock/task-dock.ts`). |
| Copy link | hover bar | Copies `/chat?conversation=<id>#<message id>`. The page scrolls to that message and marks it. |
| Inbox door | `apps/web/src/screens/Inbox.tsx` line 78 | Point a chat mention at `/chat?conversation=` instead of `/team`. |
| Part 2: Browse and Join | new `packages/ui/src/surfaces/ChatBrowse.tsx`; create dialog gains the visibility choice | See below. |

The Team panel at `/team` and in the dock stays as it is.

## Data changes for channels (part 2)

- **Exists:** the record type, its four fields, the members table and every group command.
- **New:** one more value for `chat_kind`: `channel`. It is a group that any staff member of the same business may find and join. An invite-only channel is simply today's `group`.
- **Migration for channels: none.** `chat_kind` is free text in an existing slot, with no constraint on its values.
- **Description: one small migration.** A new system field `chat_about` on the conversation record. Add it to `CONVERSATION_SPINE` for new businesses and write its field definition for installed ones, copying the top of `20261006074341_team_conversations.sql`. No new table or column.
- A channel message keeps the comment audience `group`, so the comment record and the Inbox need no change.
- Channel names: lower case, digits and hyphens, 1 to 80 characters, unique among the business's live channels. Check under an advisory lock keyed on business and name. There is no database index to lean on.

## API changes (part 2)

1. `chat.start_group` takes an optional `open` flag. When true: kind `channel`, name normalised and unique, `members` may be empty.
2. New command `chat.join { conversationId }`. The caller's own member row only. Staff only, `chat:comment` re-read under the access lock (`standsNow`). The target must be a live `channel` of the caller's business. A group, a direct conversation and anything in another business answer NOT_FOUND.
3. New read `chat.channels`: each live channel's id, name, member count and whether the reader is in it. No message content. Staff only, `chatsNow` asked inside the query.
4. `lockGroup` (`core-records/src/team/groups.ts`) and `canManage` (`conversations.ts`) accept `channel` beside `group`, so send, rename, add people and leave work unchanged.
5. `chat.conversations` also returns `about`, `creatorId` and `createdAt`. `chat.rename_group` takes an optional `about` (same manager rule), or add `chat.set_about` if that reads cleaner.
6. `ChatConversationView.kind` and `ConversationKind` gain `'channel'`. Web: `team/chat.ts` (`talkOf`), `asked.ts` and `outbox.ts` treat it as a group.
7. Register each new name everywhere the existing ones are: `command-names.ts`, `surface.ts`, `write-operands-chat.ts`, `data-effects-chat.ts`, `read-operands.ts`, `reads/catalogue.ts`, `reads/requests.ts`, `chat-handlers.ts`, `tests/commands/command-catalogue-pin.test.ts`, `docs/local/API.md`, `docs/local/AUTHORITY.md`.
8. Tests beside `tests/api/c71-g-*.test.ts`: join; a second join changes nothing; a client is refused; another business is refused; a group and a direct conversation cannot be joined; a non-member cannot read or post.

## Reused unchanged

`chat.conversations`, `chat.messages`, `chat.send_direct`, `chat.send_group`, `chat.mark_read`, `chat.rename_group`, `chat.change_members`, `chat.leave`. The outbox and failed-send retry. Read markers and unread counts. Mention Inbox items. The dock task panel and its draft. `task.search`, `task.read`, `team.list`. The live hub with its 30 second floor (`apps/web/src/data/live.ts`).

## Acceptance checks Nathan can click

Part 1:
1. The rail shows Chat with Channels and Direct messages. Unread shows as a bold name and a number or dot.
2. Open a direct message, type, press Enter. It appears under your name. Reload: still there.
3. In a channel, type `@`, pick a teammate, send. They get an Inbox item that opens this conversation.
4. Type `#`, pick a task, send. The message shows a chip with the task's key and name.
5. Press the chip. The task panel opens on the right. Change the due date there. The task page shows the new date.
6. Hover a message and press Make a task. A new-task draft opens with the message as its name.
7. Hover a message and press Copy link. Paste it in a new tab: it opens the same conversation on that message.
8. Press + beside Channels, name it, add two people, create. It appears in the rail for all three of you.
9. At phone width the rail folds into the menu and the conversation fills the screen.

Part 2:
10. Create a channel with "Everyone on the team". Sign in as a teammate: it is under Browse channels, not yet in their rail.
11. They press Join. It moves into their rail and they can post.
12. Sign in as a client user: no Chat in the menu, `/chat` shows nothing, and no channel is ever listed.
13. Scroll a channel to its start: the description shows once, there, with Edit description. The header shows only the name and people.

## Part 3: agent conversations in the chat sidebar (separate, after parts 1 and 2)

**Hard prerequisite: #1483 must be fixed and merged first.** It is open. `contextOf` in `packages/core-commands/src/commands/conversation-context.ts` checks no owner, so a colleague's session can be handed another person's earlier agent messages. Do not start part 3 until it is closed. The rule for this part: each person only ever sees their own agent conversations.

- **Exists:** the Agent pop-out in the dock, with its conversations, history list and model picker. UI: `packages/ui/src/surfaces/AssistantPanel.tsx` and `surfaces/assistant/` (`transcript.tsx`, `asker.tsx`, `tab-row.tsx`, `history.tsx`, `proposal-card.tsx`). App: `apps/web/src/views/assistant.tsx`, `apps/web/src/assistant/` (`chats.ts`, `kept.ts`, `models.ts`, `store.ts`), `apps/web/src/dock/agent-dock.ts`. Server: reads `conversation.list` (the caller's own conversations only: id, title, last activity), `conversation.read`, `conversation.models`; commands `conversation.start`, `conversation.message`, `conversation.rename`, `conversation.set_model`, `conversation.set_scope`.
- **New (web only, no migration, no new command):** an Agents section in the rail under Direct messages, fed by `conversation.list`: the eight most recent, then a row that opens the existing history. A row opens that conversation in the chat page at `/chat?agent=<id>`, drawn with the pop-out's own `Transcript`, `Asker` and model picker on the same store, so a conversation is one thing in both places. "New agent chat" is the pop-out's new tab: nothing is stored until the first question.
- **Not there today:** named agents. A row is a conversation with a title you can rename; "Ops agent" in the mockup is a title. There is also no unread and no last-message preview: the list carries only the last activity time, so show that. The mockup's dot is a reply that landed while you were elsewhere, held in the tab's memory only.
- **Privacy:** the section and the page open only ids from the reader's own `conversation.list`. `conversation.read` also serves a holder of the read-any grant; the chat page must not use that reach. Tests: a colleague's list shows none of the owner's, `/chat?agent=<another person's id>` shows not found, and a client sees no Agents section.
- **Estimate:** about 2 to 3 hours once #1483 is closed.
- **Checks Nathan can click:** ask in the pop-out, then open Chat: the same conversation is under Agents with the same messages. Ask from the chat page, then open the pop-out's history: it is there. Sign in as a teammate: none of your agent conversations are listed.

## Part 4: your own sidebar (separate, after part 1; agent rows need part 3)

Each row gets a "…" menu on hover (always shown on touch), in the app's menu dress (`.menu`, `.menu__opt` in `packages/ui/src/styles/2-select.css`), with the letter shortcuts the mockup shows. Everything here is one person's own arrangement. Nobody else, the owner included, can see or tell what you pinned, muted, archived or named a section.

- **Where it is kept: the per-person table that already exists.** `person_preferences` (`migrations/0067_person_preferences.sql`) holds one row per business, person and key, and `preference.read` and `preference.save` reach the caller's own row and no one else's. Its own rule is that a preference is a new key, never a new table, and `tasks.pinned` is the pattern to copy. So: **no migration, no new command, no new table.** A separate table keyed by person and conversation would do the same job with a migration and a tenancy review; build one only if these keys outgrow the store.
- **New keys** (add to `isPreferenceKey` and `admitsPreference` in `packages/core-records/src/preferences/`, to the fix lists in `commands/preference-save.ts`, and to `docs/local/API.md`):
  - `chat.sections`: an ordered list of at most 12 `{ id, name, items }`. The first is always `pinned`. `items` is the conversation ids in the order shown, at most 128 across all sections, each id once. A name is 1 to 30 characters.
  - `chat.muted`, `chat.unread`, `chat.archived`: each a list of at most 128 unique conversation ids.
  - `chat.sort`: `recent`, `unread` or `name`. `chat.folded`: the ids of the sections folded shut.
- **Listing an id grants nothing.** The rail draws only rows that `chat.conversations` (and, after part 3, the reader's own `conversation.list`) returned. An id that is not among them is skipped and dropped at the next save. This is the same rule as `tasks.pinned`.
- **Web:** a store beside `apps/web/src/shell/layout-store.ts` (same tab copy, same one save per change, in order). The menu, sections and sort control go in `chat-rail.tsx` and a new `packages/ui/src/surfaces/ChatRailMenu.tsx`.
- **What each item does:**
  - Open in new window: a plain link to `/chat?conversation=<id>` in a new tab.
  - Pin or Unpin, Move to section, New section: rewrite `chat.sections`. A conversation in no section sits in its own kind's section (Channels, Direct messages, Agents). Removing a section sends its conversations back there.
  - Mark as unread: adds the id to `chat.unread`; the row shows a dot until it is opened. The server's read marker only moves forward (`conversations.ts`, `greatest`), so this is a flag, not a change to the unread count.
  - Mute: the row loses its bold and its number. A mention still shows its number, and Inbox items still arrive.
  - Rename: channels use the existing `chat.rename_group` (its manager rule decides who sees the item; everyone sees the new name). Agent conversations use `conversation.rename`. Direct messages have no name.
  - Leave channel: the existing `chat.leave`. Archive (direct messages and agent conversations): hides the row for you only. An archived direct message comes back when it has something unread. Archived rows are listed behind "Archived" at the foot, with Restore.
  - Sort (Recent activity, Unread first, A to Z) orders Channels, Direct messages and Agents. Pinned and your own sections keep your order. Drag a row to reorder it there, or onto a section to move it. **Drag is the first thing to cut if time runs short** (about 30 minutes).
- **Out of part 4:** Delete for agent conversations. The mockup draws it with a confirm step, but no delete command exists for them today. See the decisions.
- **Tests** beside `tests/api/preferences.test.ts`: each key refuses a bad shape; a teammate's `preference.read` returns none of yours; an id from another business or a conversation you are not in is never drawn.
- **Estimate:** about 3 hours (2.5 without drag). No security review is forced, since nothing about who can read a conversation changes, but say so in the pull request.
- **Checks Nathan can click:** pin a channel: it moves to Pinned and stays after a reload. Make a section "Clients", move two channels in, drag to reorder, reload: same order. Mute a channel, have a teammate post: no bold, no number. Mark a conversation unread: a dot until you open it. Archive a direct message: gone from the list, back under Archived. Sign in as a teammate: their sidebar shows none of your pins, sections, mutes or archives.

## Risks

- **Open channels change who can read a conversation.** Today only its members can, and the owner has no way round that. A channel lets any staff member join themselves. This is the riskiest part. Run `/security-review` before the pull request (AGENTS.md: tenancy and auth), and write the isolation tests first.
- **Tenancy.** Every new query keeps `business_id = $1`. `chat.join` must never accept an id from another business, and `chat.channels` must never list one. Test with two businesses.
- **Clients.** Every handler and read starts with `isInternalReader` and answers NOT_FOUND to anyone else. Client people and agents are never members (`allStaff`). The rail section is not drawn on the client face.
- **History on joining.** The existing rule is that a member reads nothing written before they joined. Build part 2 with that rule (reuse `changeGroupMembers`); it needs no read-path change. The mockup shows earlier messages after joining; that is the decision below.
- **Cost on every page.** The rail section re-reads the conversation list on every page. Keep it to the one list read on the existing signal and 30 second floor.
- **The shared shell.** `Shell.tsx` is used by every page. The new prop must be optional and draw nothing when absent.

## Decisions for Nathan

1. When someone joins a channel, should they see what was said before they joined? Slack does. The spec builds the safer "from joining onward" first. Showing history is a small follow-up, but it is a change to a privacy rule and wants its own review.
2. Reactions and threads are drawn in the mockup and left out of this build. Reactions need a database migration. Say which you want first.
3. Agents: today a conversation has a title and a model, not a named agent. If you want standing agents such as "Ops agent" with their own instructions, that is a new feature beyond part 3.
4. Deleting an agent conversation for good: the mockup shows it, the app cannot do it yet. Archive (hide it for you) is in part 4. Say if you want a real delete built; it removes data, so it wants its own review.
