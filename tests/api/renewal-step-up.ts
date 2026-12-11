// SPDX-License-Identifier: AGPL-3.0-only
//
// The renewal world's step-up (`renewal-world.ts`): the provider's factor
// verify as GoTrue answers it, and a step-up on a kept session through it.

import { keepingRefresh } from '../../apps/api/auth/renewal-custody.ts';
import type { FactorProvider } from '../../packages/core-commands/src/index.ts';
import type { VerifiedSubject } from '../../packages/core-records/src/index.ts';
import { signBearer } from '../support/sign-in.ts';
import { issueRefresh, now, renewal, type Session, world } from './renewal-world.ts';

const refused = async () =>
  await Promise.resolve({ ok: false as const, fault: 'refused' as const });

/** The provider's verify as GoTrue answers it: the presented claims at aal2, and a new refresh token. */
export function upgrading(): FactorProvider & { readonly issued: string[] } {
  const issued: string[] = [];
  return {
    issued,
    verifiedFactors: async () => await Promise.resolve({ ok: true, value: ['factor-one'] }),
    enrol: refused,
    remove: refused,
    signOut: refused,
    verify: async (accessToken) => {
      const claims = JSON.parse(
        Buffer.from(accessToken.split('.')[1] ?? '', 'base64url').toString('utf8'),
      ) as Record<string, unknown>;
      const up = {
        ...claims,
        iat: now(),
        exp: now() + 3600,
        aal: 'aal2',
        amr: [...((claims['amr'] as unknown[]) ?? []), { method: 'totp', timestamp: now() }],
      };
      const refreshToken = issueRefresh(up);
      issued.push(refreshToken);
      return {
        ok: true,
        value: { accessToken: await signBearer(up), refreshToken, expiresIn: 3600 },
      };
    },
  };
}

export const presentedOf = (
  subject: string,
  sessionId: string,
  signedInAt: number,
): VerifiedSubject =>
  ({
    provider: 'supabase',
    subject,
    sessionId,
    assurance: { level: 'aal1', signedInAt },
  }) as VerifiedSubject;

/** A step-up on a kept session through the provider's verify: its new access token. */
export async function stepUp(session: Session): Promise<string> {
  const signedInAt = Number((session.claims['amr'] as { timestamp: number }[])[0]?.timestamp);
  const kept = keepingRefresh(upgrading(), {
    database: world.db.app,
    businessId: world.alpha,
    presented: presentedOf(session.subject, session.sessionId, signedInAt),
    renewal,
    startsRenewal: false,
  });
  const verified = await kept.verify(session.token, 'factor-one', '123456');
  return verified.ok ? verified.value.accessToken : '';
}
