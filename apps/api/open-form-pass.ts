// SPDX-License-Identifier: AGPL-3.0-only
//
// The pass a form made in the app is given out with (#4151, #4208), and the one setting it is
// signed with. A browser can keep no secret, so the pass proves nothing about a person: it says
// that this server gave out this version of this form at this time. It is good for two hours,
// for that business, form and version alone, and holds a mark of its own, by which #4211 counts
// what one pass has sent.
//
// `OPEN_FORMS_KEY` is 32 random bytes or more in base64. It has no other use: a key the signed
// way (`enquiry-hook.ts`) also signs with is refused at the start, since that one is known to
// the website that sends with it.

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { ENQUIRY_HOOK_SETTINGS } from './enquiry-hook.ts';

export const OPEN_FORMS_SETTING = 'OPEN_FORMS_KEY';
export const PASS_MS: number = 2 * 60 * 60 * 1000;

const KEY_BYTES = 32;
const BASE64 = /^[A-Za-z0-9+/_-]+={0,2}$/u;

export interface OpenForms {
  /** Read once at start; never logged. */
  readonly key: Buffer;
}

const sameBytes = (one: Buffer, other: Buffer): boolean =>
  one.length === other.length && timingSafeEqual(one, other);

/** The key, or nothing without the setting; a bad one throws, naming it and never its value. */
export function openFormsOption(environment: Readonly<Record<string, string | undefined>>): {
  readonly openForms?: OpenForms;
} {
  const set = environment[OPEN_FORMS_SETTING] ?? '';
  if (set === '') return {};
  const key = Buffer.from(set, 'base64');
  if (!BASE64.test(set) || key.length < KEY_BYTES) {
    throw new Error(
      `${OPEN_FORMS_SETTING} is not at least ${String(KEY_BYTES)} random bytes, base64-encoded.`,
    );
  }
  const signed = environment[ENQUIRY_HOOK_SETTINGS.secret] ?? '';
  if (sameBytes(key, Buffer.from(signed.replace(/^whsec_/u, ''), 'base64'))) {
    throw new Error(
      `${OPEN_FORMS_SETTING} is the key of ${ENQUIRY_HOOK_SETTINGS.secret}; make one of its own.`,
    );
  }
  return { openForms: { key } };
}

/** What a pass was given out for. Nothing in it is secret, and nothing names a person or a row. */
export interface PassFor {
  readonly business: string;
  readonly form: string;
  readonly version: number;
}

export interface Pass extends PassFor {
  /** When it was given out, in milliseconds. */
  readonly at: number;
  /** This pass's own, 32 hex digits. */
  readonly mark: string;
}

/** A keyed mark of `text`, for one use: a mark made for one is never good for another. */
export const markOf = (openForms: OpenForms, use: string, text: string): Buffer =>
  createHmac('sha256', openForms.key).update(`${use}\u0000${text}`).digest();

const signature = (openForms: OpenForms, said: string): string =>
  markOf(openForms, 'pass', said).toString('base64url');

export function givePass(openForms: OpenForms, to: PassFor, now: number): string {
  const said = [to.business, to.form, to.version, now, randomBytes(16).toString('hex')].join('.');
  return `${said}.${signature(openForms, said)}`;
}

// Neither key can hold a dot, so a pass has six parts and one reading.
const PASS =
  /^(?<business>[a-z0-9-]{1,63})\.(?<form>[a-z0-9-]{1,64})\.(?<version>[1-9][0-9]{0,8})\.(?<at>[0-9]{13})\.(?<mark>[0-9a-f]{32})\.(?<by>[A-Za-z0-9_-]{43})$/u;

export type ReadPass =
  | { readonly ok: true; readonly pass: Pass }
  | { readonly ok: false; readonly code: 'PASS_BAD' | 'PASS_OLD' };

/**
 * The pass, if this server signed it for this business and form within the last two hours. One
 * changed, or given for another form, is bad; one that is right but too old is said to be old, so
 * that the page can fetch another.
 */
export function readPass(
  openForms: OpenForms,
  sent: string,
  asked: Pick<PassFor, 'business' | 'form'>,
  now: number,
): ReadPass {
  const parts = PASS.exec(sent)?.groups;
  if (parts === undefined) return { ok: false, code: 'PASS_BAD' };
  const { business = '', form = '', mark = '', by = '' } = parts;
  const expected = signature(openForms, sent.slice(0, -(by.length + 1)));
  if (!sameBytes(Buffer.from(by), Buffer.from(expected))) return { ok: false, code: 'PASS_BAD' };
  if (business !== asked.business || form !== asked.form) return { ok: false, code: 'PASS_BAD' };
  const at = Number(parts['at']);
  if (now - at > PASS_MS || at > now) return { ok: false, code: 'PASS_OLD' };
  return { ok: true, pass: { business, form, version: Number(parts['version']), at, mark } };
}
