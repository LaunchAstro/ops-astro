// SPDX-License-Identifier: AGPL-3.0-only
//
// The file scanner's settings (#4004). Every one is in one file only its owner
// may read, named by `FILE_SCANNER_SETTINGS_FILE`, so no secret is in an
// argument, the launchd job or a log. The names are a closed list: any other
// name in the file, and any other process's login, key or secret in the
// environment, stops the start, since the scanner must hold nothing that could
// read or write a file or a table by another way. A problem names the setting
// and never its value.

import { closeSync, fstatSync, openSync, readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { isBusinessId } from '../../packages/core-records/src/index.ts';
import { HELD_ELSEWHERE } from '../api/held-elsewhere.ts';

export const SETTINGS_FILE = 'FILE_SCANNER_SETTINGS_FILE';

const NAMES = [
  'FILE_SCANNER',
  'DATABASE_FILE_SCANNER_URL',
  'GOTRUE_URL',
  'MEDIA_GATE_SCANNER_SECRET',
  'FILE_SCANNER_BUSINESSES',
  'FILE_SCANNER_HEARTBEAT_URL',
] as const;
type Name = (typeof NAMES)[number];
type Given = Readonly<Record<string, string | undefined>>;

export interface FileScannerSettings {
  /** A login that is a member of `ops_astro_scanner` and of nothing else. */
  readonly database: string;
  /** The hosted sign-in issuer, whose host carries the media gate too. */
  readonly issuer: string;
  readonly gateSecret: string;
  readonly businesses: readonly string[];
  /** The off-box watcher's address, a secret; unset, nothing is pinged. */
  readonly heartbeat: string | undefined;
}

/** Another process's setting: a database login, a store's or provider's key, a backup's. */
const FOREIGN = /^(?:DATABASE_|MEDIA_|SUPABASE_|BACKUP_|RESTORE_|PG|AWS_|R2_)/u;
/** What would let a recorder or a preloaded module read this process, or weaken its TLS. */
const NODE_NAMES = new Set([
  'NODE_OPTIONS',
  'NODE_V8_COVERAGE',
  'NODE_TLS_REJECT_UNAUTHORIZED',
  'NODE_EXTRA_CA_CERTS',
]);
const TLS = new Set(['require', 'verify-ca', 'verify-full']);
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);

const isSet = (value: string | undefined): boolean => (value ?? '') !== '';

function environmentProblem(env: Given): string | undefined {
  const wrong = Object.keys(env).find(
    (name) =>
      isSet(env[name]) &&
      (FOREIGN.test(name) || HELD_ELSEWHERE.includes(name) || NODE_NAMES.has(name)),
  );
  return wrong === undefined ? undefined : `${wrong} may not be in the scanner's environment`;
}

/** The file's contents: opened once, so the mode checked is that of the file read. */
function contentsOf(file: string): Given | string {
  let descriptor: number | undefined;
  try {
    descriptor = openSync(file, 'r');
    if ((fstatSync(descriptor).mode & 0o077) !== 0)
      return 'the settings file is readable by others';
    return { ...parseEnv(readFileSync(descriptor, 'utf8')) };
  } catch {
    return 'the settings file is unreadable';
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
  }
}

/** A postgres address, over TLS unless the database is on this machine. */
function databaseProblem(raw: string): string | undefined {
  const name: Name = 'DATABASE_FILE_SCANNER_URL';
  const url = URL.parse(raw);
  if (url === null || !/^postgres(?:ql)?:$/u.test(url.protocol))
    return `${name} is not a database login (postgres://...)`;
  const modes = url.searchParams.getAll('sslmode');
  const tls = modes.length === 1 && TLS.has(modes[0] ?? '') && !url.searchParams.has('ssl');
  return tls || LOOPBACK.has(url.hostname) ? undefined : `${name} does not require TLS`;
}

/** The settings, `off`, or the one problem that stops the start. */
export function fileScannerSettings(env: Given): FileScannerSettings | 'off' | { problem: string } {
  const surroundings = environmentProblem(env);
  if (surroundings !== undefined) return { problem: surroundings };
  const file = env[SETTINGS_FILE] ?? '';
  if (file === '') return { problem: `${SETTINGS_FILE} names no file` };
  const given = contentsOf(file);
  if (typeof given === 'string') return { problem: given };
  const unknown = Object.keys(given).find((name) => !(NAMES as readonly string[]).includes(name));
  if (unknown !== undefined) return { problem: `${unknown} is no setting of the scanner's` };
  const read = (name: Name): string => given[name] ?? '';
  if (read('FILE_SCANNER') === '' || read('FILE_SCANNER') === 'off') return 'off';
  if (read('FILE_SCANNER') !== 'on') return { problem: 'FILE_SCANNER is neither on nor off' };
  const database = databaseProblem(read('DATABASE_FILE_SCANNER_URL'));
  if (database !== undefined) return { problem: database };
  if (!isSet(read('GOTRUE_URL'))) return { problem: 'GOTRUE_URL is not set' };
  if (!/^[\w-]{43,128}$/u.test(read('MEDIA_GATE_SCANNER_SECRET')))
    return { problem: 'MEDIA_GATE_SCANNER_SECRET is not a random caller secret' };
  const businesses = read('FILE_SCANNER_BUSINESSES')
    .split(',')
    .map((id) => id.trim().toLowerCase());
  if (!businesses.every((id) => isBusinessId(id)))
    return { problem: 'FILE_SCANNER_BUSINESSES is not a comma-separated list of business ids' };
  const heartbeat = read('FILE_SCANNER_HEARTBEAT_URL');
  if (heartbeat !== '' && URL.parse(heartbeat)?.protocol !== 'https:')
    return { problem: 'FILE_SCANNER_HEARTBEAT_URL is not an HTTPS address' };
  return {
    database: read('DATABASE_FILE_SCANNER_URL'),
    issuer: read('GOTRUE_URL'),
    gateSecret: read('MEDIA_GATE_SCANNER_SECRET'),
    businesses: [...new Set(businesses)],
    heartbeat: heartbeat || undefined,
  };
}
