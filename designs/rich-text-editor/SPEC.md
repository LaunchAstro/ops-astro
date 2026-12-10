# Spec: one shared rich text editor for Ops Astro

Written 10 Dec 2026 against GitHub `main` 5326a1231 (Docs code) and the local clone at f29297c22 (task code; the clone is six weeks behind, so line numbers may have moved). Mockup: `mockups/task-page-concepts/d/` (toolbar at `index.html:166-186`).

## 1. Goal and scope

One editor and one read-only renderer, built once in `packages/ui`, used first by the task description, then Docs pages (#2493, client folders #2930), client brand voice pages (#2934, which are Docs pages in a client folder), and later chat.

What exists today:
- Task description: a generic, unslotted `text` field in the task record's `data` jsonb (`packages/core-records/src/tasks/spine.ts:333`), visibility `internal` (the default, `tasks/install.ts:78`), so no client sees it. Written whole through `task.update` under `task:write` with a revision check; agents may write it (`AGENT_UPDATE_FIELDS`, `core-commands/src/commands/tasks-write.ts:431`); CLI `--description` (`apps/cli/verbs.ts:100`). Read by `reads/tasks.ts:125` and `reads/detail.ts:164`. No length cap found. Not searchable (unslotted), no mentions (mentions are comments only, `core-records/src/inbox/mentions.ts`), audit stores changed field names only (`migrations/20261011034325_audit_field_changes.sql`), duplicate copies it verbatim.
- Shown by `apps/web/src/screens/task/Markdown.tsx`, a hand-rolled safe Markdown subset (headings as bold paragraphs, lists, bold, inline code, links drawn as words only, never `innerHTML`), and as a plain `<p>` in `packages/ui/src/surfaces/TaskPage.tsx:127`. Edited as a plain textarea (`Writing.tsx`).
- Docs pages store the body as Markdown text (`docs_pages.body`, check `<= 200000` chars, a version row per write) and already reuse the task `Markdown.tsx` renderer; editing is a textarea (`screens/docs/PageEditor.tsx`).
- Already decided (roadmap #655, LF-1, 28 Sep): Tiptap 3, Markdown as the agent surface, block ids later, no CRDT, no Tiptap Pro.

In for v1: paragraphs, headings H1 to H3, bold, italic, underline, block quote, bullet and numbered lists (nested up to 3 deep), links, line breaks, undo and redo, keyboard shortcuts, Markdown shortcuts while typing (`## `, `- `, `1. `, `> `), paste from Google Docs, Word and web pages reduced to the allowed set. Inline code is kept for reading only (existing descriptions and briefs use it); no toolbar button.

Out for v1: images and files, tables, code blocks, colours, mentions inside text, comments in text, live collaboration, version compare, block ids (U41 adds them beside the Markdown, unchanged by this spec).

## 2. Library

Recommendation: Tiptap 3 on ProseMirror, as LF-1 already chose. MIT, maintained weekly, React bindings, schema-driven (anything not in the schema cannot exist in the document, which is most of the paste defence), and the path U41 takes for block ids and agent suggestions. LF-1 measured about 139 KB gzip; the editor is loaded only when someone starts editing (dynamic import), so read-only pages pay nothing.

Alternatives: Lexical (MIT, smaller, but a second engine against LF-1 and weaker Markdown round-trip); a Markdown textarea editor such as CodeMirror (people see `**` and `#`, which is what Nathan asked to move away from); BlockNote (built on Tiptap, its useful parts are the paid `xl` packages LF-1 excluded).

Exact pins (each past the repo's 7-day `minimumReleaseAge` on 10 Dec; all MIT, all pass `scripts/licences/check.mjs`):
- `packages/ui/package.json` dependencies: `@tiptap/core` 3.35.1, `@tiptap/react` 3.35.1, `@tiptap/pm` 3.35.1, `@tiptap/starter-kit` 3.35.1 (includes link, underline, lists; code block, strike, horizontal rule switched off), `@tiptap/extensions` 3.35.1 (placeholder).
- Root `package.json` dependencies (shared code in `core-wire` takes its packages from the root, as `zod` does): `markdown-it` 14.3.3 (moved from devDependencies, already in the lockfile) and `prosemirror-markdown` 1.14.0 (uses markdown-it, so browser and server share one parser).
- Not 3.35.2 or prosemirror-markdown 1.14.1: under 7 days old today. The builder may take them once a week old.

## 3. Storage format

One canonical format: restricted Markdown, "Astro Markdown v1". Not ProseMirror JSON, because Docs bodies are already Markdown, descriptions are already Markdown-ish text read by agents, LF-1 makes Markdown the agent surface, and a Markdown string keeps every existing column, field type and version table as they are. No schema change in any piece.

v1 grammar (markdown-it, `html: false`, `linkify: false`, `breaks: true`, indented code and fenced code off, tables and images off):
- Blocks: paragraph, `#`/`##`/`###` heading, `>` quote, `-` bullet list, `1.` numbered list, list items nested to depth 3.
- Marks: `**bold**`, `*italic*`, `++underline++` (Markdown has no underline; `++` is the markdown-it-ins convention, implemented as a 20-line rule in our parser, not a new package), `[words](address)`, `` `code` `` (read only).
- A single newline is a line break, matching today's renderer.

Derived plain text: `toPlainText(markdown)` in `core-wire`, computed on read, not stored. Used for notification previews, list previews, agent context where plain is wanted, and Docs search when U42 lands. A stored copy is added only if search needs an index, by the writer in the same transaction.

Existing descriptions: no rewrite and no migration. Plain text is valid v1 Markdown and today's renderer already treats it as Markdown. Known differences under the new parser: `_word_` and `*word*` become italic, `> ` becomes a quote, `&amp;` becomes `&`, a backslash escapes. Piece (b) ships a read-only report script that counts, per business, descriptions and Docs pages whose rendering changes, without printing content. If the count is material, a follow-up escapes those characters in place, keeping the old text in a backup table (reversible). Expectation: a handful.

Saving: the editor serialises back to canonical Markdown. If the canonical form of the loaded text equals what the editor produces, nothing is saved, so opening and closing an old description never rewrites it.

Versioning: `RICH_TEXT_FORMAT = 1` lives in `core-wire`. Stored text carries no marker. Rule: a later format may only add constructs, so every v1 string reads the same forever. Anything that would change how stored text reads needs its own migration and owner line.

## 4. Safety

- Server is the authority. `canonicaliseRichText(input, limits)` in `core-wire` parses, walks the token tree against the allow list, and either refuses (`FIELD_VALUE_INVALID`, naming the reason) or returns canonical Markdown. `task.create`, `task.update` (person and agent) and `docs.page.create`/`docs.page.update` call it before writing. The client runs the same function, so a refusal is rare and never a surprise.
- Allow list: nodes `doc, paragraph, heading(1-3), blockquote, bulletList, orderedList, listItem, hardBreak, text`; marks `bold, italic, underline, link, code`. Anything else from Markdown (tables, images, fences, HTML) is carried as literal text, never dropped silently and never rendered as markup.
- Links: `https:`, `mailto:` and in-product paths (the existing `isInProductLink`). Refused: `javascript:`, `data:`, `vbscript:`, `file:`, `http:` (recommendation, see section 9), protocol-relative `//host`, any control character or encoded scheme trick (parse with `URL`, compare the protocol, reject on parse failure). Rendered as `<a target="_blank" rel="noopener noreferrer nofollow">`; in-product links stay in the tab. Max 2,048 characters per address.
- Limits: description 50,000 characters (new), Docs body 200,000 (the existing check), at most 1,000 links, list depth 3. Over a limit is refused, not cut.
- Paste: Tiptap parses pasted HTML only into schema nodes, so scripts, styles, iframes, images and classes cannot enter. On top: `transformPastedHTML` strips everything but text structure, pasted links go through the same link rule (bad ones become plain text), and pasted Markdown text is parsed by our parser.
- Rendering: the renderer walks the parsed token tree and returns React elements this file names. No `dangerouslySetInnerHTML`, no `setContent(html)`; the editor is loaded from Markdown through prosemirror-markdown. The existing CSP (`script-src 'self'; object-src 'none'`, `apps/web/index.html:11`) stays; Tiptap needs no `eval`.
- Client-facing: descriptions and Docs are internal today. When a client surface shows rich text, it uses the same renderer in `audience="client"` mode, which draws in-product links as words (no internal addresses shown to a client).
- Business lines: the format holds no record references, ids or mentions, so text cannot reach another business. Separation stays where it is: the command's business and grant checks. Tests assert that rich text adds no new read.
- Tests (`tests/rich-text/`): a hostile corpus through `canonicaliseRichText` and the renderer: `<script>`, `<img onerror>`, `[x](javascript:alert(1))`, `JaVaScRiPt:`, `java\nscript:`, `%6Aavascript:`, `data:text/html`, entity-encoded schemes, `//evil.example`, nested-list bombs, 5 MB input, raw HTML blocks. Each is refused or rendered inert (jsdom: zero `script`, zero `on*` attributes, every `href` matches the allow list). Paste tests with real Google Docs and Word HTML. A crafted `task.update` and `docs.page.update` payload sent straight to the API, as a person and as an agent, is refused. Isolation: business A's text with B's in-product link renders as a link B's own checks refuse. Round trip: every v1 construct parses and serialises to the same string (property test over generated documents).

## 5. Shared component API

`packages/core-wire/src/rich-text/` (pure, no DOM; used by web, ui, commands, CLI and agents):
- `format.ts`: `RICH_TEXT_FORMAT`, allow lists, limits per surface (`description`, `docs_page`, later `chat`).
- `parse.ts`: the one markdown-it instance, the `++underline++` rule.
- `canonical.ts`: `canonicaliseRichText(text, surface)` returning `{ ok, markdown } | { ok: false, reason }`.
- `href.ts`: `allowedHref(address, audience)`.
- `plain.ts`: `toPlainText(markdown, maxChars?)`.
- Export through `packages/core-wire/src/index.ts`.

`packages/ui/src/rich-text/`:
- `RichTextView.tsx`: `<RichTextView source={string} audience="team" | "client" empty={ReactNode} />`.
- `RichTextEditor.tsx`: `<RichTextEditor value={string} surface="description" onSave={(markdown) => Promise} onCancel placeholder ariaLabel />`, lazy-loaded through `RichTextEditorLazy`; keeps today's save rules (blur or Ctrl/Cmd+Enter saves, Escape restores, a refusal keeps the typing).
- `Toolbar.tsx`: the mockup's ghost buttons (B, I, U, H1-H3 picker, quote, bullets, numbers, link with an address field), `aria-pressed` states, phone-width wrap.
- `bridge.ts`: prosemirror-markdown parser and serialiser mapped to Tiptap's node names.
- `rich-text.css` in `packages/ui/src/styles/`, using the existing `.md .tt__prose` tokens; headings render one level down (H1 as `h2`) so the page title stays the only `h1`.
- Gallery entries in `packages/ui/src/kit/gallery.tsx` (light, dark, phone width); exports in `packages/ui/src/index.ts`.

## 6. Agents

- Read: agents keep getting the stored Markdown (the CLI, broker tools and task reads already return it). A `--plain` CLI flag and a `plain` option on reads return `toPlainText` for notification-style use.
- Write: agents send Markdown, as today, through `task.update` and the Docs commands. The server canonicalises: unsupported constructs carried as text, unsafe links refused with a reason the agent can act on, the answer says `normalised: true` when the stored text differs from what was sent.
- The agent brief stays a raw Markdown field (it is the agent's own voice) but renders through `RichTextView`, replacing `Markdown.tsx`.
- Tool descriptions for agents name the v1 grammar in two lines so agents write what will render.

## 7. Rollout

Each piece is its own ticket, branch and pull request from `main`, under 1,000 product lines, tests first, Sol review on the exact head.

- (a) Format, renderer, editor, server function (about 3 days). Creates the `core-wire/src/rich-text/` and `ui/src/rich-text/` files above, the gallery entries, `tests/rich-text/`, the dependency pins and lockfile. Adds dependencies, so the licence, audit and size checks must pass and the pins go in the pull request body. No migration. No sign-in, money or separation code. Run `/security-review` (it is a sanitiser).
- (b) Task description adopts it (about 2 days, after a). Changes `apps/web/src/screens/task/Writing.tsx`, `DraftFields.tsx`, `task-draft.ts`, `packages/ui/src/surfaces/TaskPage.tsx`, `core-commands/src/commands/tasks-write.ts` (canonicalise on create and update, person and agent), deletes `apps/web/src/screens/task/Markdown.tsx` (brief and Docs move to `RichTextView`), adds the read-only report script. No schema migration; a data fix only if the report says so. Touches the agent write path, so `/security-review`; no director read needed.
- (c) Docs adopt it (about 2 days, after a, and after #2943 merges). Changes `apps/web/src/screens/docs/PageEditor.tsx`, `DocsPage.tsx`, `core-commands/src/commands/docs.ts` (canonicalise bodies). Brand voice pages (#2934) get it for free as Docs pages. File-disjoint from (b) except the deleted `Markdown.tsx` import, so (b) lands first. Runs inside client folders, which #2943 made a separation piece: director read of the range. No migration. Coordinate with the CRM lane and with U41 (#497), which builds block ids on this editor rather than a second one.
- (d) Chat and comments, later (about 3 days). Adds a `chat` surface, mentions as a new node (with its own design), and client-audience comments rendered in `client` mode. Touches client-visible content and mentions: director read and `/security-review`. Separate spec when it starts.

(b) and (c) can run in parallel after (a) if (c) keeps its own import of the old renderer until (b) deletes it.

## 8. Acceptance checks Nathan can click (staging, made-up clients)

1. Open a task, edit its description: the toolbar shows B, I, U, heading, quote, bullets, numbers, link; each button works and lights up when the cursor is inside that format.
2. Type `## Plan` and a space: it becomes a heading. Type `- ` : a bullet list. Ctrl/Cmd+B, I, U work.
3. Add a link to `https://example.com`: it opens in a new tab. Try `javascript:alert(1)`: the editor says the address is not allowed.
4. Copy a formatted section from a Google Doc and paste: headings, bold and lists survive; colours, fonts and images do not.
5. Save, reload: it looks the same. Open an old plain description: it looks as it did, and closing it without typing does not change its history.
6. Ask an agent in a side chat to write a description with a heading and a list: it shows formatted.
7. On a phone-width window and in dark mode, the toolbar wraps and the text reads cleanly.
8. Open a Docs page and a client's folder page (after c): the same editor and toolbar.

## 9. Risks and open decisions

Riskiest part: the server-side canonicaliser and the round trip between the editor and Markdown. If they disagree, text changes on save or an unsafe link slips through. Mitigation: one parser on both sides, the hostile corpus, the round-trip property test, and the no-change-no-save rule.

Decisions for Nathan:
1. Underline: stored as `++text++` (most other tools show it as plain `++text++`). Recommend yes; the alternative is dropping underline.
2. Old descriptions: render them under the new rules without rewriting, after the report counts how many change. Recommend yes.
3. Agent Markdown the editor cannot show (tables, images, code blocks): keep it as visible text rather than refuse the write. Recommend keep as text.
4. Plain `http://` links: refuse (only `https://`, `mailto:` and in-app links). Recommend refuse; the editor offers to switch to https.
5. Description size cap of 50,000 characters (about 25 pages). Recommend yes.
6. Agent brief keeps its plain Markdown box (not the toolbar editor) but renders the same way. Recommend yes.
7. Chat and comments wait for piece (d) with its own spec, because mentions and client-visible comments need a separation review. Recommend yes.
