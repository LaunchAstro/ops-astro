// SPDX-License-Identifier: AGPL-3.0-only
//
// What a form made in the app may hold (#4151, #4204), judged on every save. A draft may lack
// what publishing asks for (`missingToPublish`), but nothing wrong is ever kept: a website is one
// exact https address, the link to the privacy policy is https and nothing else, since the
// script puts it on other people's websites, and the other contact is an email address or a
// phone number by its shape.

import { z } from 'zod';
import type { FormContent } from '../../../core-records/src/index.ts';
import { readableText } from './values.ts';

const LONG = /^[^\p{Cc}\p{Zl}\p{Zp}]*$/u;

/** One line a person reads, trimmed; empty in a draft that isn't finished. */
const line = (most: number) =>
  z
    .string()
    .max(most)
    .refine((value) => value === '' || readableText(value))
    .transform((value) => value.trim());
const needed = (most: number) => line(most).refine((value) => value !== '');
/** Text that may run over several lines. */
const lines = (most: number) =>
  z
    .string()
    .max(most)
    .transform((value) => value.replaceAll('\r\n', '\n').trim())
    .refine((value) => value.split('\n').every((one) => LONG.test(one)));

/** The label the browser sends is lower-case ASCII, so any other spelling would never match. */
const LABEL = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
const WEBSITE = new RegExp(`^https://(?:${LABEL}\\.)+[a-z]${LABEL}(?::[0-9]{1,5})?$`, 'u');

/** Whether `value` is one website exactly as a browser names a page's origin. */
export function isWebsite(value: string): boolean {
  // The URL's own origin drops a default port and refuses one out of range.
  return (
    value.length <= 253 &&
    WEBSITE.test(value) &&
    URL.canParse(value) &&
    new URL(value).origin === value
  );
}

const POLICY = /^https:\/\/[^\s\p{Cc}"'<>\\^`{|}]+$/u;

/** Whether `value` is an https address a visitor may be sent to, with no login in it. */
export function isPolicyUrl(value: string): boolean {
  if (!POLICY.test(value) || !URL.canParse(value)) return false;
  const { protocol, username, password } = new URL(value);
  return protocol === 'https:' && username === '' && password === '';
}

const EMAIL = /^[^\s@<>"',;:\\]+@[^\s@<>"',;:\\]+\.[^\s@<>"',;:\\]+$/u;
const PHONE = /^\+?[0-9(][0-9 ()-]*$/u;

/** Whether `value` is an email address or a phone number, by its shape. */
export const isContact = (value: string): boolean =>
  EMAIL.test(value) || (PHONE.test(value) && value.replaceAll(/\D/gu, '').length >= 6);

/** The keys of the questions every form has or may have; one of its own can't take them. */
const FIXED: ReadonlySet<string> = new Set([
  'name',
  'email',
  'message',
  'phone',
  'business',
  'interest',
]);

const unique = (all: readonly string[]): boolean => new Set(all).size === all.length;

const question = z
  .strictObject({
    key: z
      .string()
      .regex(/^[a-z][a-z0-9_]{0,62}$/u)
      .refine((key) => !FIXED.has(key)),
    label: needed(200),
    kind: z.enum(['short', 'long', 'choice']),
    required: z.boolean(),
    private: z.boolean(),
    choices: z.array(needed(200)).max(30).refine(unique),
  })
  .refine((one) => (one.kind === 'choice' ? one.choices.length >= 2 : one.choices.length === 0), {
    path: ['choices'],
  });

const extra = z.enum(['off', 'optional', 'required']);
const empty = (value: string): boolean => value === '';

const CONTENT = z.strictObject({
  extras: z.strictObject({ phone: extra, business: extra, interest: extra }),
  questions: z
    .array(question)
    .max(10)
    .refine((all) => unique(all.map((one) => one.key))),
  notice: z.strictObject({
    collector: line(200),
    purpose: lines(1000),
    sharedWith: lines(1000),
    overseas: lines(1000),
    access: lines(1000),
    policyUrl: z
      .string()
      .max(500)
      .refine((value) => empty(value) || isPolicyUrl(value)),
  }),
  websites: z.array(z.string().refine(isWebsite)).max(20).refine(unique),
  contact: line(254).refine((value) => empty(value) || isContact(value)),
  thanks: lines(500),
});

/** What to send, by the draft's own part. */
export const DRAFT_FIXES: Readonly<Record<string, string>> = {
  extras: 'Send phone, business and interest, each as off, optional or required.',
  questions:
    'Send up to 10 questions, each with a key and a label of its own, and 2 to 30 choices where it is a list.',
  notice: 'Send every part of the privacy notice as text, and policyUrl as an https address.',
  websites:
    'Send each website once as its exact address, such as https://www.example.com, with no path.',
  contact: 'Send contact as an email address or a phone number.',
  thanks: 'Send thanks as text of up to 500 characters.',
};
const WHOLE = 'Send draft with extras, questions, notice, websites, contact and thanks.';

export type ReadDraft =
  | { readonly ok: true; readonly content: FormContent }
  | { readonly ok: false; readonly fields: readonly string[]; readonly fixes: readonly string[] };

/** The draft as it is kept, or each field that is wrong, such as `draft.questions.2.choices`. */
export function readDraft(sent: unknown): ReadDraft {
  const parsed = CONTENT.safeParse(sent);
  if (parsed.success) return { ok: true, content: parsed.data };
  const paths = parsed.error.issues.map((issue) => issue.path.map(String));
  return {
    ok: false,
    fields: [...new Set(paths.map((path) => ['draft', ...path].join('.')))].toSorted(),
    fixes: [...new Set(paths.map(([part]) => DRAFT_FIXES[part ?? ''] ?? WHOLE))],
  };
}

/** The name of a form, or undefined when it isn't one. */
export function readFormName(sent: unknown): string | undefined {
  const parsed = needed(120).safeParse(sent);
  return parsed.success ? parsed.data : undefined;
}

/** What a new form starts with: nothing asked but name, email and message, on no website. */
export const NEW_FORM: FormContent = {
  extras: { phone: 'optional', business: 'off', interest: 'off' },
  questions: [],
  notice: {
    collector: '',
    purpose: '',
    sharedWith: '',
    overseas: '',
    access: '',
    policyUrl: '',
  },
  websites: [],
  contact: '',
  thanks: 'Thank you. Your message has been sent.',
};

/** The fields that still stop a draft from being published. */
export function missingToPublish(content: FormContent): readonly string[] {
  const notice = Object.entries(content.notice).map(([part, text]) => [`notice.${part}`, text]);
  return [
    ...[...notice, ['contact', content.contact], ['thanks', content.thanks]]
      .filter(([, text]) => text === '')
      .map(([field]) => String(field)),
    ...(content.websites.length === 0 ? ['websites'] : []),
  ];
}
