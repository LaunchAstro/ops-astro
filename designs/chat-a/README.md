# Team chat, concept A

**This mockup is the source of truth for the build. Build from this mockup,
Ops Astro components only, no invented UI.** Anything the mockup does not show
is out of scope: ask, don't invent.

Picked by Nathan on 10 December 2026. `SPEC.md` beside it is the build brief,
mapped to the existing chat code.

## Open it

Open `index.html` in a browser (or serve this folder, for example
`npx serve designs/chat-a`). Everything is in memory; a reload puts it back.
The data is made up (the clients are the repo's made-up clients).

## What is being built from it

The build covers **Part 1** (the chat page at `/chat`, web only, no migration)
and **Part 2** (open channels anyone on the team can find and join, plus a
channel description; one small migration). See `SPEC.md` for both.

The mockup also draws things that are **not** in this build. Leave them out:

- Part 3, agent conversations in the chat sidebar (blocked on #1483).
- Part 4, each person's own sidebar: pins, sections, mute, mark unread,
  archive, sort, the row menu and drag.
- Reactions, reply in a thread, "Task made from this message", search,
  editing or deleting a message, rich text, attachments.

## What the owner asked for (round notes, 10 December 2026)

A Slack-like chat between team members: a sidebar with Channels and Direct
messages, the conversation, and a composer. Channels are new beside direct
messages (create one, join one). A task mentioned in chat opens the task
panel on the right, editable. Agents in chat and rich text come later.

## Notes for the builder

- `styles.css` sets its own `:root` tokens so the page renders on its own.
  Do not copy that block: use `packages/ui/src/styles/1-tokens.css`.
- `app.js` is demonstration wiring, not code to copy.
- The ticket holds the component map and the acceptance checks.
