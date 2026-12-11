# Shared rich text

Piece (a) supplies Astro Markdown v1 and the shared components. Task and Docs
adoption belongs to #2964 and the Docs adoption ticket. No screen or command
starts using this editor here.

Import `RichTextView` and `RichTextEditorLazy` from the UI entry point. Mount the
lazy editor only when editing starts. Key it by the task or page owner so a
pending draft cannot move between records. Pass the host's saved Markdown as
`value`; `onSave` resolves only after the host accepts the write and rejects
with a useful message on refusal. The host keeps its business, grant and
revision checks. It also owns navigation and whether to close after saving.

A host that retains an explicit Save button can pass `onChange` to hold the
unsaved Markdown and feed it back as `value`, with `saveOnBlur={false}`.
The draft callback retains over-limit typing; every save still validates it.
Keyboard Save calls `onSave` even after the host has received its draft.
The host's own Save must validate with `canonicaliseRichText` too.

While a save is pending, the editor and formatting toolbar are read-only for
that submitted snapshot. Editing resumes when the save settles; a refusal
keeps the draft. Escape restores the draft but cannot undo a server write
that has already started.

`RichTextView` requires an explicit `audience`. Client mode renders in-product
links as words. It performs no reads. The renderer builds named React elements,
and the editor loads ProseMirror nodes from the shared parser, never HTML.

The wire function `canonicaliseRichText(text, surface)` refuses invalid text
without truncation. Description and Docs limits are 50,000 and 200,000 UTF-16
code units. Call it in each adopting command before writing. `toPlainText`
derives previews; it does not store another copy. Existing records need no
migration, and opening and closing an unchanged value does not save it.

The focused proofs are in `tests/rich-text`. The bundle proof builds the real
UI entry and checks its static chunk closure for Tiptap and ProseMirror. Set
`RICH_TEXT_BUNDLE_REPORT` to a scratch path to record gzip sizes.
