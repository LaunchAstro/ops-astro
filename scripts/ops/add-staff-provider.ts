// SPDX-License-Identifier: AGPL-3.0-only
//
// The staff tool's calls to the provider's admin API (add-staff.ts), through
// the agent login tool's one call (`providerCall`): GOTRUE_URL alone, no
// redirect followed, a time and a size limit, the provider's own words never
// printed. An admission's user is made with the admission's id as its marker
// and its address confirmed, so no mail is sent; a rerun finds that user by
// its address and accepts it only when the marker names the same admission.

import { providerCall } from './agent-login-provider.ts';
import { listedId, Refusal } from './staging-reset.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

/** What the tool asks of the provider. Tests stand in for it on loopback. */
export interface StaffProvider {
  /** The admission's user: made now, or found by its address bearing the admission's marker. */
  userFor(
    admission: { readonly id: string; readonly address: string },
    password: string,
  ): Promise<string>;
  /** A user's address and whether the provider holds it confirmed; null when none. */
  identity(
    subject: string,
  ): Promise<{ readonly email: string; readonly confirmed: boolean } | null>;
}

interface User {
  readonly id?: unknown;
  readonly email?: unknown;
  readonly email_confirmed_at?: unknown;
  readonly app_metadata?: { readonly ops_astro_staff_provision?: unknown };
}

/** The provider at GOTRUE_URL, with SUPABASE_SERVICE_KEY. */
export function gotrueProvider(env: Readonly<Record<string, string>>): StaffProvider {
  const call = async (method: string, path: string, body?: unknown) =>
    await providerCall(env, method, path, body);
  return {
    async userFor(admission, password) {
      const asked = {
        email: admission.address,
        password,
        email_confirm: true,
        app_metadata: { ops_astro_staff_provision: admission.id },
      };
      const made = await call('POST', '/admin/users', asked);
      let user = made.status === 200 || made.status === 201 ? (made.body as User) : undefined;
      if (user === undefined) {
        if (made.status !== 422)
          throw new Refusal(`the provider refused the user (${made.status})`);
        const id = await listedId(
          async (path, method) => await call(method, path),
          admission.address,
        );
        if (typeof id !== 'string' || !UUID.test(id))
          throw new Refusal('the provider holds the address but lists no user for it');
        user = (await call('GET', `/admin/users/${id}`)).body as User | undefined;
      }
      const { id, email, app_metadata: marker } = user ?? {};
      if (typeof id !== 'string' || !UUID.test(id) || email !== admission.address)
        throw new Refusal("the provider's answer named no user for this address");
      if (marker?.ops_astro_staff_provision !== admission.id)
        throw new Refusal(
          "the provider's user for this address was not made by this admission: " +
            'an earlier staff login is corrected with reconcile, never admitted again',
        );
      return id;
    },
    async identity(subject) {
      const read = await call('GET', `/admin/users/${subject}`);
      if (read.status === 404) return null;
      if (read.status !== 200)
        throw new Refusal(`the provider did not read the user (${read.status})`);
      const { id, email, email_confirmed_at: confirmedAt } = (read.body ?? {}) as User;
      if (id !== subject || typeof email !== 'string')
        throw new Refusal("the provider's answer named no user for this subject");
      return { email, confirmed: typeof confirmedAt === 'string' && confirmedAt !== '' };
    },
  };
}
