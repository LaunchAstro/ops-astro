// SPDX-License-Identifier: AGPL-3.0-only
//
// The sign-in address's project, judged as the agent login tool and the staff
// tool judge it (agent-login.ts, add-staff.ts).

import { Refusal } from './staging-reset.ts';

/** GOTRUE_URL's project; a loopback stand-in belongs to none. */
export function signInProject(value: string): string | undefined {
  const url = URL.parse(value);
  if (url?.protocol === 'http:' && url.hostname === '127.0.0.1') return undefined;
  const project = /^([a-z]{20})\.supabase\.co$/u.exec(url?.hostname ?? '')?.[1];
  if (url?.protocol !== 'https:' || project === undefined || url.pathname !== '/auth/v1')
    throw new Refusal("GOTRUE_URL is not a project's sign-in address");
  return project;
}
