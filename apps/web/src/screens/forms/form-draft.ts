// SPDX-License-Identifier: AGPL-3.0-only
//
// What a person has typed into one form and not yet seen saved (#4206). It is held above the
// form's own read, so a read that fails, a refused save or a walk back to the list keeps it, and
// it names the revision it was typed over, so a save after somebody else's is told, never merged.

import type { FormContent, FormView } from '../../../../../packages/core-wire/src/index.ts';

export interface Typed {
  /** The draft's revision this was typed over. */
  readonly base: number;
  readonly name: string;
  readonly draft: FormContent;
  /** The revision a save made of exactly this; absent while it isn't saved. */
  readonly savedAs?: number;
}

/** What stands over `form`: nothing once a read shows the save. */
export const typedOver = (typed: Typed | undefined, form: FormView): Typed | undefined =>
  typed?.savedAs !== undefined && form.revision >= typed.savedAs ? undefined : typed;

/** The form as the fields show it: what was typed, else what is saved. */
export const shownOf = (typed: Typed | undefined, form: FormView): Typed =>
  typedOver(typed, form) ?? { base: form.revision, name: form.name, draft: form.draft };

export const isUnsaved = (typed: Typed | undefined): boolean =>
  typed !== undefined && typed.savedAs === undefined;

/** A change on top of what is shown. */
export function edited(
  shown: Typed,
  change: { readonly name?: string; readonly draft?: Partial<FormContent> },
): Typed {
  return {
    base: shown.savedAs ?? shown.base,
    name: change.name ?? shown.name,
    draft: { ...shown.draft, ...change.draft },
  };
}

/** After `sent` was saved as `revision`: saved, or, typed on since, over the new revision. */
export const afterSave = (
  now: Typed | undefined,
  sent: Typed,
  revision: number,
): Typed | undefined =>
  now === undefined
    ? undefined
    : now === sent
      ? { ...sent, base: revision, savedAs: revision }
      : { ...now, base: revision };

const blank = (text: string): boolean => text.trim() === '';

/** What to say beside a field: the server's refusal of it, else that publishing needs it. */
export type Beside = (field: string) => { readonly error?: string; readonly needed?: string };

/** The parts that still stop this from being published; the server asks the same again. */
export function lacking(draft: FormContent): ReadonlySet<string> {
  const { notice, contact, thanks, websites } = draft;
  return new Set([
    ...Object.entries(notice)
      .filter(([, text]) => blank(text))
      .map(([part]) => `notice.${part}`),
    ...(blank(contact) ? ['contact'] : []),
    ...(blank(thanks) ? ['thanks'] : []),
    ...(websites.every((one) => blank(one)) ? ['websites'] : []),
  ]);
}

/** The draft as it is sent: the empty lines of a list are typing, not answers. */
export const toSend = (draft: FormContent): FormContent => ({
  ...draft,
  websites: draft.websites.map((one) => one.trim()).filter((one) => one !== ''),
  questions: draft.questions.map((question) => ({
    ...question,
    choices:
      question.kind === 'choice'
        ? question.choices.map((one) => one.trim()).filter((one) => one !== '')
        : [],
  })),
});
