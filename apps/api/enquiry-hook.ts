// SPDX-License-Identifier: AGPL-3.0-only
//
// Enquiries from a form outside the app, `POST /api/hooks/enquiries/<business>` (#3342). A system
// route like the email hooks: mounted only with its three settings, with no sign-in and no person
// grant. The signature is the authority: Standard Webhooks' headers over the raw bytes, checked
// before anything is parsed, under a secret that belongs to one business and one form. The
// address and the body name both, and a message naming another is refused.
//
// An answer is a code and nothing else, and nothing is logged. The sending site reads 2xx as
// recorded and everything else as "add it by hand", and mails the enquiry whatever we say, so a
// refusal loses nothing. A delivery already recorded is 200, never a conflict.
//
// Nothing is held in memory that an answer rests on: the app runs in several copies, so repeats
// and limits are settled in the database (`enquiry-land.ts`). The one thing kept here is when a
// refused signature last raised its signal, at most one a minute from each copy, so that a flood
// of forged messages cannot fill the alerts' table.

import type { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import {
  FORM_KEY,
  landEnquiry,
  readEnquiry,
  type EnquiryOutcome,
} from '../../packages/core-commands/src/index.ts';
import {
  EMAIL_HOOK_MAX_BYTES,
  isEmailHookSecret,
  STANDARD_WEBHOOK_HEADERS,
  verifySignedHook,
} from '../../packages/core-connectors/src/index.ts';
import {
  isBusinessId,
  OPEN_FORM_PREFIX,
  type Database,
} from '../../packages/core-records/src/index.ts';
import type { SecuritySignal } from './alerts/detect.ts';

export const ENQUIRY_HOOK_PATH = '/api/hooks/enquiries/:business';

export const ENQUIRY_HOOK_SETTINGS = {
  secret: 'ENQUIRY_HOOK_SECRET',
  business: 'ENQUIRY_HOOK_BUSINESS',
  form: 'ENQUIRY_HOOK_FORM',
} as const;

/** The shortest key the contract lets a site sign with. */
const KEY_BYTES = 24;
const BUSINESS_KEY = /^[a-z0-9][a-z0-9-]{0,62}$/u;

export interface EnquiryHook {
  /** `whsec_` and its key, read once at start; never logged. */
  readonly secret: string;
  /** The key of the one business it files into, and of the one form it hears. */
  readonly business: string;
  readonly form: string;
}

export type EnquiryHookSettings =
  | { readonly kind: 'absent' }
  | { readonly kind: 'invalid'; readonly problem: string }
  | ({ readonly kind: 'configured' } & EnquiryHook);

const invalid = (problem: string): EnquiryHookSettings => ({ kind: 'invalid', problem });

/** All three settings or none: one alone, or a bad one, is a problem naming the setting only. */
export function enquiryHookSettings(
  environment: Readonly<Record<string, string | undefined>>,
): EnquiryHookSettings {
  const names = ENQUIRY_HOOK_SETTINGS;
  const secret = environment[names.secret] ?? '';
  const business = environment[names.business] ?? '';
  const form = environment[names.form] ?? '';
  if (secret === '' && business === '' && form === '') return { kind: 'absent' };
  const strong =
    isEmailHookSecret(secret) &&
    Buffer.from(secret.slice('whsec_'.length), 'base64').length >= KEY_BYTES;
  if (!strong) {
    return invalid(
      `${names.secret} is not whsec_ and a key of at least ${String(KEY_BYTES)} bytes`,
    );
  }
  if (!BUSINESS_KEY.test(business)) return invalid(`${names.business} is not a business key`);
  if (!FORM_KEY.test(form)) return invalid(`${names.form} is not a form key`);
  // #4204: a form made in the app is open to anybody, so no signed message may name one.
  if (form.startsWith(OPEN_FORM_PREFIX)) return invalid(`${names.form} is an open form's key`);
  return { kind: 'configured', secret, business, form };
}

/** The hook for `composeApi`, or nothing; a bad setting throws, naming it and never its value. */
export function enquiryHookOption(environment: Readonly<Record<string, string | undefined>>): {
  readonly enquiryHook?: EnquiryHook;
} {
  const read = enquiryHookSettings(environment);
  if (read.kind === 'invalid') throw new Error(`${read.problem}.`);
  if (read.kind === 'absent') return {};
  return { enquiryHook: { secret: read.secret, business: read.business, form: read.form } };
}

export interface EnquiryHookOptions extends EnquiryHook {
  readonly resolveBusiness: (key: string) => Promise<string | undefined>;
  /** The clock, in milliseconds; a test moves it. */
  readonly now?: () => number;
  readonly observe?: (signal: SecuritySignal) => void;
}

const STATUS: Readonly<Record<EnquiryOutcome, 200 | 429 | 503>> = {
  RECORDED: 200,
  ALREADY_RECORDED: 200,
  RATE_LIMITED: 429,
  INTAKE_SHUT: 503,
};

/** A refused signature, as the security detections count it: the source, no business. */
const REFUSED: SecuritySignal = {
  kind: 'webhook-signature-failed',
  business: '',
  source: 'enquiry-hook',
};
const SIGNAL_EVERY_MS = 60_000;

/** Mount the hook on `server`, the way `composeApi` does. */
export function mountEnquiryHook(
  server: Hono,
  database: Database,
  options: EnquiryHookOptions,
): void {
  const now = options.now ?? Date.now;
  const tooLarge = bodyLimit({
    maxSize: EMAIL_HOOK_MAX_BYTES,
    onError: (context) => context.json({ code: 'HOOK_TOO_LARGE' }, 413),
  });
  let signalled = Number.NEGATIVE_INFINITY;
  const refused = (): void => {
    if (now() - signalled < SIGNAL_EVERY_MS) return;
    signalled = now();
    options.observe?.(REFUSED);
  };
  server.post(ENQUIRY_HOOK_PATH, tooLarge, async (context) => {
    try {
      const raw = new Uint8Array(await context.req.raw.arrayBuffer());
      const headers = context.req.raw.headers;
      const verdict = verifySignedHook(
        raw,
        (name) => headers.get(name),
        options.secret,
        Math.floor(now() / 1000),
        STANDARD_WEBHOOK_HEADERS,
      );
      if (!verdict.ok) {
        refused();
        return context.json({ code: verdict.code }, 401);
      }
      const sent = readEnquiry(raw, verdict.id);
      if (sent === undefined) return context.json({ code: 'HOOK_MALFORMED' }, 400);
      if (context.req.param('business') !== options.business || sent.formKey !== options.form) {
        return context.json({ code: 'HOOK_WRONG_FORM' }, 403);
      }
      const business = await options.resolveBusiness(options.business);
      if (business === undefined || !isBusinessId(business)) {
        return context.json({ code: 'INTAKE_SHUT' }, 503);
      }
      const landed = await landEnquiry(database, business, sent);
      return context.json({ code: landed }, STATUS[landed]);
    } catch {
      return context.json({ code: 'HOOK_FAULT' }, 503);
    }
  });
}
