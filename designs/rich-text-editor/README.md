# One shared rich text editor

**This spec, with the toolbar in `designs/task-page-d/`, is the source of
truth for the build. Build from this mockup, Ops Astro components only, no
invented UI.** Anything the mockup and spec do not show is out of scope: ask,
don't invent.

`SPEC.md` is the full spec (10 December 2026): Tiptap 3.35.1, restricted
Markdown storage ("Astro Markdown v1"), and a server-side check that
canonicalises every write.

## Where the look comes from

The editor has no page of its own. Its toolbar and editing box are drawn in
the task page mockup: open `designs/task-page-d/index.html` and click into
the description. The toolbar is the app's ghost buttons: B, I, U, the heading
picker (Normal text, Heading 1, Heading 2, Heading 3), quote, bulleted list,
numbered list and link with an address field.

## What is being built now

**Piece (a) only**: the format, the renderer, the editor and the server
function, in `packages/core-wire/src/rich-text/` and
`packages/ui/src/rich-text/` (about 3 days). No screen uses it yet.

Follow-on, not in this build:

- (b) the task description adopts it (built with the task page, concept D).
- (c) Docs pages adopt it, after #2943.
- (d) chat and comments, with mentions, under its own spec.

## Notes for the builder

- Section 9 of the spec lists the owner's decisions. Build to the recommended
  answer unless the ticket says otherwise.
- The mockup's editing box uses `contenteditable` and `execCommand`. That is
  demonstration wiring only: the build uses Tiptap as the spec says.
