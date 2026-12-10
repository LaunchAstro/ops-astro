# Task page, concept D: the split page

**This mockup is the source of truth for the build. Build from this mockup,
Ops Astro components only, no invented UI.** Anything the mockup does not show
is out of scope: ask, don't invent.

Approved by Nathan on 10 December 2026 as the target for the full task page
at `/task/:key`. It supersedes the Hub mockup's task page for this screen only.

## Open it

Open `index.html` in a browser (or serve this folder, for example
`npx serve designs/task-page-d`). Everything is in memory: nothing is saved,
sent or published. The data is made up (Meridian Dental is one of the repo's
made-up clients; the page address uses `.example`).

## What it shows

- **Left, the task, laid out as the dock task panel lays it out**: name, ask,
  star and the More menu; the Team and Agent tabs; the whose-move and rank
  strip with the Ad hoc and Client access ticks; the field grid (Assignee,
  Client, Due date, Estimate, Category, Stage, Status, Tags, Page link); the
  description as rich text; subtasks; and a read-only Activity log (All or
  Work only, grouped by day, older days folded). This side scrolls with the
  page.
- **Right, sticky**: the time row on one line (Start timer, log box, Log,
  progress bar, total, a three-dot button for the entries), then the
  conversation (Internal, Client, All activity) with the @mention composer at
  the bottom. The column starts at 30% of the width and is resized with the
  dock panel's grip; the width is remembered.
- **The More menu**: Copy link, Duplicate without contents, Archive, Delete
  (confirm, then to the bin with Undo).
- **Narrow screens (900px and under)**: one column, the chat under the task.

## What the owner asked for (round notes T1 to T13, 10 December 2026)

T4 split page, task left as the side panel lays it out, chat right and
sticky. T5 the Activity log is read-only: writing happens in the chat. T6 and
T7 the chat column resizes like the app's sidebar, and the time controls sit
on one line, wrapping only when narrow. T7 the real build uses Ops Astro
components and styles only, with no new design elements. T8 the chat starts at
30%, the tab underline sits on the divider, the description is rich text. T9
roomier description, gap under the chat tabs, "4 entries" becomes a three-dot
button. T11 heading picker (Normal, H1, H2, H3), underline and quote. T12 one
shared editor, built once (see `designs/rich-text-editor/`). T13 Archive and
Delete in the header menu, mirroring what the app supports.

## Notes for the builder

- The markup and class names mirror the app's own components (`PanelHead`,
  `PanelFields`, `StyledSelect`, `DatePicker`, `TagField`, `Ticks`,
  `Subtasks`, `Time`, `Comments`, `Thread`, `CommentComposer`, `TabStrip`,
  `EdgeGrip`). Classes starting `d` (`dsplit`, `dchat`, `dact`, `drt`,
  `dmore`, `dnotice`, `dpage`) are the mockup's own; the ticket says which are
  new components and which map to existing ones.
- `styles.css` carries a copy of the app's stylesheet so the page renders on
  its own. Do not lift its `:root` tokens: use `packages/ui/src/styles/1-tokens.css`.
- `app.js` is demonstration wiring. Its handlers are evidence of intent, not
  code to copy (`docs/design-system/TASK-PAGE.md`, "How to read behaviour").
- The ticket holds the component map and the acceptance checks.
