// SPDX-License-Identifier: AGPL-3.0-only
//
// The stand-in sign-in provider's answers for sign-in-world.ts (#2717): its
// sign-out, one authenticator factor, and a factor verify that upgrades the
// presented token as GoTrue does.

import type { IncomingMessage, ServerResponse } from 'node:http';
import { signBearer } from '../support/sign-in.ts';
import { gotrueQrSvg } from './gotrue-qr-svg.ts';

export const now = (): number => Math.floor(Date.now() / 1000);

export type Reply = (request: IncomingMessage, response: ServerResponse) => void;

export const json =
  (status: number, value: unknown): Reply =>
  (_request, response) => {
    response.writeHead(status, { 'content-type': 'application/json' });
    response.end(JSON.stringify(value));
  };

const signedOut: Reply = (_request, response) => {
  response.writeHead(204);
  response.end();
};

/** The stand-in provider's good answers: sign-out, and one authenticator factor. */
export const GOOD: Readonly<Record<string, Reply>> = {
  'POST /logout?scope=local': signedOut,
  'POST /logout?scope=others': signedOut,
  'POST /factors': json(200, {
    id: 'factor-one',
    type: 'totp',
    totp: { qr_code: gotrueQrSvg(2000), secret: 'S', uri: 'otpauth://totp/x' },
  }),
  'POST /factors/factor-one/challenge': json(200, { id: 'challenge-one', type: 'totp' }),
  'POST /factors/factor-one/verify': json(200, {
    access_token: 'aal2-access-token',
    refresh_token: 'refresh-token',
    expires_in: 3600,
  }),
};

/**
 * The factor verify as GoTrue answers it: the presented password token's own
 * claims, session id included, signed again at aal2 with the code's time.
 */
export const UPGRADING: Reply = (request, response) => {
  const [, payload = ''] = (request.headers.authorization ?? '')
    .replace(/^Bearer /u, '')
    .split('.');
  const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
    readonly amr?: readonly unknown[];
  };
  const answer = async (): Promise<void> => {
    const token = await signBearer({
      ...claims,
      aal: 'aal2',
      amr: [...(claims.amr ?? []), { method: 'totp', timestamp: now() }],
    });
    json(200, { access_token: token, refresh_token: 'refresh-token', expires_in: 3600 })(
      request,
      response,
    );
  };
  void answer();
};
