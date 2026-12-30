// SPDX-License-Identifier: AGPL-3.0-only
//
// What a website pastes to carry a form (#4151): one element that names the business and the
// form, with the form's other contact inside it, and one script tag. The contact is written into
// the page itself, so it shows even when the script never loads. Nothing in it is secret.

const ESCAPES: Readonly<Record<string, string>> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
};
const escaped = (text: string): string => text.replaceAll(/[&<>"]/gu, (one) => ESCAPES[one] ?? '');

/** Where the script is served, on the app's own address. */
export const EMBED_SCRIPT = '/embed/form.js';

const contactLink = (contact: string): string =>
  contact.includes('@')
    ? `<a href="mailto:${escaped(contact)}">${escaped(contact)}</a>`
    : `<a href="tel:${contact.replaceAll(/[^+0-9]/gu, '')}">${escaped(contact)}</a>`;

export function snippetOf(form: {
  readonly origin: string;
  readonly business: string;
  readonly key: string;
  readonly contact: string;
}): string {
  return [
    `<ops-astro-form business="${escaped(form.business)}" form="${escaped(form.key)}">`,
    `  <p>Contact us: ${contactLink(form.contact)}</p>`,
    '</ops-astro-form>',
    `<script async src="${escaped(form.origin)}${EMBED_SCRIPT}"></script>`,
  ].join('\n');
}
