// SPDX-License-Identifier: AGPL-3.0-only
//
// The entry of the named owner's command (#4075, `owner-recovery.ts`): the
// real terminal, the one database connection and the network. It is built
// into one file with its libraries (`scripts/build-owner-recovery.mjs`) and
// installed with a Node of its own, all owned by root. Run there as
//
//   /Library/OpsAstro/owner-recovery/run check
//   /Library/OpsAstro/owner-recovery/run reset

import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { setTimeout as pause } from 'node:timers/promises';
import postgres from 'postgres';
import {
  ownerRecovery,
  type RecoveryCalls,
  type RecoverySettings,
  type RecoveryState,
} from './owner-recovery.ts';

const ROLE = 'ops_astro_owner_recovery';
const HERE = dirname(realpathSync(import.meta.filename));

/** `path` and every folder above it that root does not own alone. */
export function changeableAbove(path: string): readonly string[] {
  const found: string[] = [];
  for (let at = path; ; at = dirname(at)) {
    const { uid, mode } = lstatSync(at);
    // Group and other write; a sticky folder still lets others add a file, so it counts.
    if (uid !== 0 || (mode & 0o022) !== 0) found.push(at);
    if (at === dirname(at)) return found;
  }
}

/** A line typed with echo off; Ctrl-C and Ctrl-D end the command. */
async function askHidden(label: string): Promise<string> {
  const { stdin, stderr } = process;
  stdin.setRawMode(true);
  stdin.setEncoding('utf8');
  stderr.write(`${label}: `);
  try {
    return await new Promise<string>((resolve) => {
      let typed = '';
      const onData = (chunk: string): void => {
        for (const char of chunk) {
          if (char === '\u0003' || char === '\u0004') {
            stdin.setRawMode(false);
            stderr.write('\nNothing was changed.\n');
            process.exit(130);
          }
          if (char === '\r' || char === '\n') {
            stdin.off('data', onData);
            resolve(typed);
            return;
          }
          typed = char === '\u007F' || char === '\b' ? typed.slice(0, -1) : typed + char;
        }
      };
      stdin.on('data', onData);
      stdin.resume();
    });
  } finally {
    stdin.setRawMode(false);
    stdin.pause();
    stderr.write('\n');
  }
}

async function askPlain(label: string): Promise<string> {
  const lines = createInterface({ input: process.stdin, output: process.stderr });
  try {
    return await lines.question(`${label}: `);
  } finally {
    lines.close();
  }
}

/**
 * The one connection. With a `certificate` the server must prove the address's
 * own name by it, or nothing is sent; without one only a loopback is spoken to.
 * The address is taken apart here, so the driver reads no setting of its own from it.
 */
function dial(address: string, password: string, certificate?: string): postgres.Sql {
  const url = new URL(address);
  if (certificate === undefined && !['127.0.0.1', '[::1]'].includes(url.hostname))
    throw new Error('no certificate');
  return postgres({
    host: url.hostname.replaceAll(/[[\]]/gu, ''),
    port: Number(url.port === '' ? 5432 : url.port),
    database: decodeURIComponent(url.pathname.slice(1)),
    username: decodeURIComponent(url.username),
    ssl:
      certificate === undefined
        ? false
        : { ca: certificate, rejectUnauthorized: true, servername: url.hostname },
    password,
    max: 1,
    prepare: false,
    connect_timeout: 15,
    onnotice: () => {},
  });
}

/** The recovery login's calls over its one connection (`dial`); it takes the role by name for each. */
export async function openRecovery(
  address: string,
  password: string,
  certificate?: string,
): Promise<RecoveryCalls> {
  const sql = dial(address, password, certificate);
  const call = async <T>(text: string): Promise<T | undefined> => {
    const rows = await sql.begin(async (tx) => {
      await tx.unsafe(`set local role ${ROLE}`);
      return [...(await tx.unsafe(text))];
    });
    return (rows as readonly unknown[])[0] as T | undefined;
  };
  const state = async (): Promise<RecoveryState> => {
    const row = await call<RecoveryState>(
      'select refusal, last, mail, worker from ops.owner_recovery_state()',
    );
    if (row === undefined) throw new Error('no state');
    return row;
  };
  try {
    await state();
  } catch (error) {
    await sql.end({ timeout: 5 }).catch(() => null);
    throw error;
  }
  return {
    state,
    ask: async () =>
      (await call<{ readonly said: string }>('select ops.ask_owner_recovery() as said'))?.said ??
      '',
    close: async () => await sql.end({ timeout: 5 }),
  };
}

async function main(): Promise<number> {
  const settingsPath = join(HERE, 'settings.json');
  const certificatePath = join(HERE, 'database-ca.crt');
  const certificate = existsSync(certificatePath)
    ? readFileSync(certificatePath, 'utf8')
    : undefined;
  const settings = JSON.parse(readFileSync(settingsPath, 'utf8')) as RecoverySettings;
  return await ownerRecovery(
    {
      settings,
      environment: process.env,
      terminal: process.stdin.isTTY && process.stderr.isTTY,
      changeable: () => [
        ...new Set(
          [
            import.meta.filename,
            join(HERE, 'run'),
            settingsPath,
            process.execPath,
            ...(certificate === undefined ? [] : [certificatePath]),
          ].flatMap((path) => changeableAbove(realpathSync(path))),
        ),
      ],
      certificate: certificate !== undefined,
      say: (line) => void process.stderr.write(`${line}\n`),
      askHidden,
      askPlain,
      open: async (password) => await openRecovery(settings.database, password, certificate),
      fetch: globalThis.fetch,
      pause: async (ms) => await pause(ms),
    },
    process.argv.slice(2),
  );
}

if (process.argv[1] !== undefined && realpathSync(process.argv[1]) === import.meta.filename) {
  try {
    process.exitCode = await main();
  } catch {
    // What was thrown can carry an address; only this line leaves.
    process.stderr.write('The command is not installed whole. Install it again.\n');
    process.exitCode = 2;
  }
}
