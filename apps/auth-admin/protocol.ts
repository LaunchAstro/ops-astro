// SPDX-License-Identifier: AGPL-3.0-only

/** Only recorded work can name an admin operation. No caller supplies a provider identity. */
export type AdminJob = 'provision' | 'ban' | 'factor';
export type AuthAdminRequest =
  | { readonly job: AdminJob; readonly business: string; readonly id: string }
  | {
      readonly job: 'password';
      readonly business: string;
      readonly id: string;
      readonly token: string;
      readonly password: string;
    };

export type AuthAdminAnswer =
  | {
      readonly ok: true;
      readonly value: 'done' | 'made' | 'taken';
      /**
       * A set password's provider time, ISO 8601 (#1042). It travels in
       * `PROVIDER_TIME_HEADER`, never the body, so an API from before it
       * still reads the answer.
       */
      readonly at?: string;
    }
  | { readonly ok: false; readonly code: 'REFUSED' | 'PASSWORD_REFUSED' | 'UNAVAILABLE' };

/** The answer header a set password's provider time travels in. */
export const PROVIDER_TIME_HEADER = 'x-provider-time';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const JOBS = new Set(['provision', 'ban', 'factor', 'password']);

export function adminRequest(value: unknown): AuthAdminRequest | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const row = value as Record<string, unknown>;
  const { job, business, id, token, password } = row;
  if (
    typeof job !== 'string' ||
    !JOBS.has(job) ||
    typeof business !== 'string' ||
    !UUID.test(business) ||
    typeof id !== 'string' ||
    !UUID.test(id)
  )
    return undefined;
  const keys =
    job === 'password' ? ['job', 'business', 'id', 'token', 'password'] : ['job', 'business', 'id'];
  if (
    Object.keys(row).length !== keys.length ||
    Object.keys(row).some((key) => !keys.includes(key))
  )
    return undefined;
  if (job !== 'password') return { job: job as AdminJob, business, id };
  if (typeof token !== 'string' || !/^[\w-]{43}$/u.test(token) || typeof password !== 'string')
    return undefined;
  const size = new TextEncoder().encode(password).length;
  return size >= 12 && size <= 72 ? { job, business, id, token, password } : undefined;
}

export const ADMIN_REFUSED: AuthAdminAnswer = { ok: false, code: 'REFUSED' };
export const ADMIN_UNAVAILABLE: AuthAdminAnswer = { ok: false, code: 'UNAVAILABLE' };
