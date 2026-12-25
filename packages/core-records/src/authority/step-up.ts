// SPDX-License-Identifier: AGPL-3.0-only
//
// The one step-up check (C59): money actions only, sixty minutes, judged once
// inside the grant check.
//
// The owner's ruling of 28 September 2026 narrowed the re-check to the money
// set and set its window here, in one place. No ticket wires its own call: a
// command whose declared key is in the money set is judged by the envelope
// straight after its grant check (`prepare.ts`), so a money command added later
// is covered the day it is declared.
//
// The window runs from the second-factor time the sign-in recorded, which a
// token refresh carries unchanged (`apps/api/auth/supabase.ts`). A team member
// steps up with the second factor. A client, who may have none, signs in
// afresh. While the installation's `money_step_up_required` setting is off, a
// live session is enough; only `settings:manage` switches it, through
// `settings.set_money_step_up`, which asks the step-up itself when it switches
// it off, and the envelope audits every switch.

import { refuseCommand, type CommandRefusal } from '../register.ts';
import type { TenantQuery } from '../tenancy/database.ts';
import type { Assurance } from '../identity/verified-subject.ts';
import { readBusinessSetting } from '../records/business-settings.ts';
import type { Action } from './grants.ts';

/** Sixty minutes: the owner's step-up window, and the only place it is set. */
export const STEP_UP_WINDOW_SECONDS: number = 60 * 60;

/** The business setting that switches the money step-up; on by default. */
export const MONEY_STEP_UP_SETTING: string = 'money_step_up_required';

/**
 * The command that switches the setting. Switching it off is asked the step-up
 * whatever the setting holds, or a stale sign-in refused a money action could
 * switch the step-up off and then move money. Switching it on asks nothing, so
 * a person without a factor can always turn the protection back on.
 */
export const MONEY_STEP_UP_SWITCH: string = 'settings.set_money_step_up';

/**
 * Tolerance for a factor time ahead of the database clock, which is the
 * provider's clock against ours. Beyond it the time is not believed.
 */
const CLOCK_SKEW_SECONDS = 60;

/**
 * The money set, from the permission key catalogue: every `billing` key,
 * `offer:decide`, `mandate:manage` and `spend:decide` (billing, invoices and
 * Xero drafts, payment links, ad spend and budgets, accepting a priced offer).
 */
export function isMoneyKey(collection: string, action: Action): boolean {
  return (
    collection === 'billing' ||
    (collection === 'offer' && action === 'decide') ||
    (collection === 'mandate' && action === 'manage') ||
    (collection === 'spend' && action === 'decide')
  );
}

export interface Standing {
  /** Null for a client person, who stands on shares and may have no factor. */
  readonly roleKey: string | null;
  readonly assurance: Assurance;
}

/**
 * Whether a sign-in is recent enough for a money action at `now` (epoch
 * seconds). A team member needs the second factor inside the window; a client
 * needs a sign-in inside it, with or without one. A time ahead of the clock by
 * more than the skew is stale, never fresh.
 */
export function judgeStepUp(standing: Standing, now: number): 'fresh' | 'stale' {
  const { assurance } = standing;
  const factor = assurance.level === 'aal2' ? assurance.factorAt : null;
  const at = standing.roleKey === null ? latest(factor, assurance.signedInAt) : factor;
  if (at === null) return 'stale';
  const age = now - at;
  return age <= STEP_UP_WINDOW_SECONDS && age >= -CLOCK_SKEW_SECONDS ? 'fresh' : 'stale';
}

/** A standing and the login it signed in through, whose recorded factors the step-up asks. */
export interface LoginStanding extends Standing {
  readonly loginId?: string;
}

/**
 * `judgeStepUp`, with the second factor the sign-in carries counted only while
 * the login has a factor verified and not removed on record (#1435). A factor
 * removed here whose removal at the provider failed still signs in at aal2;
 * the record, not the provider, says whether it stands. A standing that names
 * no login has no record to ask, so its factor does not count.
 */
export async function judgeRecordedStepUp(
  tx: TenantQuery,
  standing: LoginStanding,
  now: number,
): Promise<'fresh' | 'stale'> {
  if (standing.assurance.level !== 'aal2') return judgeStepUp(standing, now);
  const rows =
    standing.loginId === undefined
      ? []
      : await tx.query<{ readonly held: boolean }>(
          `select cardinality(ops.login_verified_factors(l.subject)) > 0 as held
             from public.logins l where l.business_id = $1 and l.id = $2`,
          [tx.businessId, standing.loginId],
        );
  if (rows[0]?.held === true) return judgeStepUp(standing, now);
  return judgeStepUp({ ...standing, assurance: { ...standing.assurance, level: 'aal1' } }, now);
}

function latest(a: number | null, b: number | null): number | null {
  if (a === null) return b;
  if (b === null) return a;
  return Math.max(a, b);
}

const STEP_UP_FIXES: readonly string[] = [
  'Sign in again with the code from your authenticator app, then retry.',
  'A money action needs a sign-in with the second factor in the last 60 minutes.',
];

/**
 * A client meets it with a password sign-in, so their refusal names `sign_in`
 * for the page to ask for the password rather than a code (C59, Q1).
 */
const SIGN_IN_FIXES: readonly string[] = [
  'Sign in again with your password, then retry.',
  'A money action needs a sign-in in the last 60 minutes.',
];

/**
 * Whether a command on this key is asked the step-up now: a key in the money
 * set while the setting is on. An absent setting row is read as on, so a
 * business that never installed it is not quietly exempt. Settings ▸ Access
 * marks its preview by this same answer (`reads/people.ts`). The switch is
 * judged separately, by `refuseStaleMoneyStep`.
 */
export async function asksMoneyStepUp(
  tx: TenantQuery,
  key: { readonly collection: string; readonly action: Action },
): Promise<boolean> {
  if (!isMoneyKey(key.collection, key.action)) return false;
  const setting = await readBusinessSetting(tx, MONEY_STEP_UP_SETTING);
  return setting === undefined || setting.value !== false;
}

/**
 * The envelope's step-up, asked after the grant check has passed. Nothing for
 * a key `asksMoneyStepUp` passes over, unless the command is the switch
 * switching it off (its `value` false); otherwise the judgement against
 * the database's own clock, inside the serving transaction.
 */
export async function refuseStaleMoneyStep(
  tx: TenantQuery,
  standing: LoginStanding,
  key: { readonly name?: string; readonly collection: string; readonly action: Action },
  request: { readonly [field: string]: unknown },
): Promise<CommandRefusal | undefined> {
  const switchesOff = key.name === MONEY_STEP_UP_SWITCH && request['value'] === false;
  if (!switchesOff && !(await asksMoneyStepUp(tx, key))) return undefined;
  // Whole seconds, as the token's times are: the boundary is one second either
  // side of sixty minutes, and a fraction of the clock is not a second. The
  // clock as read now, not the transaction's start: a step-up that expired
  // while sign-in waited on the person's row is stale (#444).
  const rows = await tx.query<{ readonly now: number }>(
    'select floor(extract(epoch from clock_timestamp()))::float8 as now',
  );
  const now = rows[0]?.now ?? Number.POSITIVE_INFINITY;
  if ((await judgeRecordedStepUp(tx, standing, now)) === 'fresh') return undefined;
  if (standing.roleKey === null)
    return refuseCommand('STEP_UP_REQUIRED', ['sign_in'], SIGN_IN_FIXES);
  return refuseCommand('STEP_UP_REQUIRED', [], STEP_UP_FIXES);
}
