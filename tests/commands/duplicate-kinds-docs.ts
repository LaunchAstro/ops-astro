// SPDX-License-Identifier: AGPL-3.0-only
//
// The docs section's rows of "Duplicate without contents" (`duplicate-kinds.ts`): a docs
// folder or page lives in the business's document space, not in a task; an agent's write names
// its task only as attribution, and task.duplicate reads no docs table, so a duplicate carries
// none of them (#2524, #2536). Kept apart so the declaration keeps under its line cap. A harness.

export const DOCS_DECLARED: Readonly<
  Record<string, { readonly carry: 'not carried'; readonly plant: string }>
> = {
  'docs.create_folder': { carry: 'not carried', plant: 'a docs folder, not task content' },
  'docs.create_page': { carry: 'not carried', plant: 'a docs page, not task content' },
  'docs.update_page': { carry: 'not carried', plant: 'a docs page version, not task content' },
  'docs.rename_folder': { carry: 'not carried', plant: 'a docs folder’s own name' },
  'docs.move_folder': { carry: 'not carried', plant: 'a docs folder’s own place' },
  // #4204: a form made in the app is the business's own, beside tasks.
  'form.create': { carry: 'not carried', plant: 'a form for a website, not task content' },
  'form.save_draft': { carry: 'not carried', plant: 'a form’s draft, not task content' },
  'form.publish': { carry: 'not carried', plant: 'a form’s version, not task content' },
  'form.close': { carry: 'not carried', plant: 'a form’s own state' },
  'form.reopen': { carry: 'not carried', plant: 'a form’s own state' },
};
