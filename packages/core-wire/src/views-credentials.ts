// SPDX-License-Identifier: AGPL-3.0-only
//
// What `credential.list` answers (#1837): the agent credentials Settings ▸
// Access lists, so one made earlier can be revoked there. Types only, as in
// `views.ts`. No secret, digest or key id is ever part of it.

import type { PersonView } from './views-task.ts';

/** One unrevoked, unexpired agent credential, under the person who issued it. */
export interface AgentCredentialView {
  readonly credentialId: string;
  readonly purpose: string;
  /** The keys it carries, as issued. */
  readonly scope: readonly { readonly collection: string; readonly action: string }[];
  readonly issuedAt: string;
  readonly expiresAt: string;
  readonly person: PersonView;
}

/**
 * `credential.list`'s answer, newest first: the caller's own, or every
 * person's for a holder of `access:manage`.
 */
export interface CredentialListResult {
  readonly ok: true;
  readonly credentials: readonly AgentCredentialView[];
}
