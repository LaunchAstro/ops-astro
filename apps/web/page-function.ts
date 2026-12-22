// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { connectionPolicy } from './connection-policy.ts';

/** Serves immutable build bytes with the deployment's runtime connection policy. */
export function pageHandler(
  html: string,
  settings: Readonly<Record<string, string | undefined>>,
): (request: Request) => Response {
  const headers = {
    'content-security-policy': connectionPolicy(settings),
    'x-frame-options': 'DENY',
    'cache-control': 'private, no-store',
    'content-type': 'text/html; charset=utf-8',
  };
  return (request) => {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response(null, { status: 405, headers: { ...headers, allow: 'GET, HEAD' } });
    }
    return new Response(request.method === 'HEAD' ? null : html, { headers });
  };
}

let handler: ((request: Request) => Response) | undefined;
function handle(request: Request): Response {
  handler ??= pageHandler(
    readFileSync(join(import.meta.dirname, 'index.html'), 'utf8'),
    process.env,
  );
  return handler(request);
}

export {
  handle as GET,
  handle as HEAD,
  handle as POST,
  handle as PUT,
  handle as PATCH,
  handle as DELETE,
  handle as OPTIONS,
};
