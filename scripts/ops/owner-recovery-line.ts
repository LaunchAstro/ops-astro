// SPDX-License-Identifier: AGPL-3.0-only
//
// The lines the named owner's command (#4075) may send a password over.

import type { RecoverySettings } from './owner-recovery.ts';

const LOOPBACK = new Set(['127.0.0.1', '[::1]']);

/**
 * Why the installed addresses may not carry a password, or nothing. Off a
 * loopback the database must prove its name by the installed certificate and
 * the sign-in service must be https: else whoever stands on the line is sent
 * what is typed. Only `sslmode` may stand in the address, once, as any other
 * setting there could take the line somewhere else.
 */
export function unsafeLine(settings: RecoverySettings, certificate: boolean): string | undefined {
  const again = 'Correct settings.json and install it again.';
  const issuer = URL.parse(settings.issuer);
  if (
    issuer === null ||
    !(
      issuer.protocol === 'https:' ||
      (issuer.protocol === 'http:' && LOOPBACK.has(issuer.hostname))
    )
  )
    return `The sign-in service's address is not https. ${again}`;
  const database = URL.parse(settings.database);
  if (
    database === null ||
    !/^postgres(?:ql)?:$/u.test(database.protocol) ||
    database.hostname === '' ||
    database.hostname.includes(',') ||
    database.username === '' ||
    database.password !== ''
  )
    return `The database's address is not one host with the recovery login's name and no password. ${again}`;
  const query = [...database.searchParams].map(([name, value]) => `${name}=${value}`).join('&');
  if (LOOPBACK.has(database.hostname) && query === '') return undefined;
  // 5432 is the pooler's session mode: one connection of the server's own for each caller.
  if (database.port !== '' && database.port !== '5432')
    return `The database's address is not on port 5432, the pooler's session mode. ${again}`;
  if (query !== 'sslmode=verify-full')
    return `The database's address does not end in ?sslmode=verify-full and nothing else. ${again}`;
  return certificate
    ? undefined
    : 'The certificate the database is proved by, database-ca.crt, is not installed beside the command.';
}
