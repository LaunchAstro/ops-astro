// SPDX-License-Identifier: AGPL-3.0-only
//
// The hosts the Vercel function answers on (S0-6, #3284). `SERVED_HOST` names
// the environment's own host. Every deployment also answers at a generated
// address of its own, and a promotion leaves the previous one running, so a
// request naming any other host, in its Host header or its own URL, a
// forwarding header notwithstanding, is refused before anything is read.
//
// The optional `BETA_SERVED_HOST` names the beta site, which runs on the same
// settings and the same live database. It is answered only when the Host
// header and the URL both name it. A request there never runs the recovery
// pass (function.ts), so the background work stays with the code the
// environment's own host serves. Code from before this setting ignores it.

/** A bare host name: no scheme, path, port or trailing dot. */
const HOST = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/u;

/** Which of the environment's hosts a request names: its own, the beta site's, or neither. */
export type ServedAs = 'own' | 'beta' | 'refused';

/**
 * Says which host a request names, from the settings. A missing or malformed
 * host throws, naming the setting and never its value.
 */
export function servedHosts(
  settings: Readonly<Record<string, string | undefined>>,
): (request: Request) => ServedAs {
  const own = (settings['SERVED_HOST'] ?? '').toLowerCase();
  if (own === '') throw new Error('SERVED_HOST is not set.');
  if (!HOST.test(own)) throw new Error('SERVED_HOST is not a bare host name.');
  const beta = (settings['BETA_SERVED_HOST'] ?? '').toLowerCase();
  if (beta !== '' && (!HOST.test(beta) || beta === own)) {
    throw new Error('BETA_SERVED_HOST is not a bare host name other than SERVED_HOST.');
  }
  return (request) => {
    const hosts = [request.headers.get('host') ?? '', new URL(request.url).host].map((host) =>
      host.toLowerCase(),
    );
    if (hosts.every((host) => host === own)) return 'own';
    if (beta !== '' && hosts.every((host) => host === beta)) return 'beta';
    return 'refused';
  };
}
