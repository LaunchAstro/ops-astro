// SPDX-License-Identifier: AGPL-3.0-only
//
// The file scanner's process on the M5 (#4004, docs/local/FILE-SCANNER.md).
//
//   node --disable-sigusr1 scripts/ops/file-scanner.mjs [--once]
//
// launchd runs it with `deploy/m5/ops-astro-file-scanner.plist`. Its settings
// are in the file `FILE_SCANNER_SETTINGS_FILE` names. Off, it exits 0 having
// opened nothing. Exit 2 names a bad setting, never its value; exit 1 is a
// database that did not answer at the start, and launchd starts it again. Told
// to stop, it finishes the file in hand.

import { setTimeout as sleep } from 'node:timers/promises';
import { connectScanner, scanDatabase } from '../../apps/file-scanner/database.ts';
import { createEngine } from '../../apps/file-scanner/engine.ts';
import { createObjectSource } from '../../apps/file-scanner/gate.ts';
import { createFileScanner } from '../../apps/file-scanner/scanner.ts';
import { fileScannerSettings } from '../../apps/file-scanner/settings.ts';
import { ping } from './heartbeat.mjs';

const LOOK_MS = 5_000;
const say = (line) => void process.stdout.write(`file scanner: ${line}\n`);
const refuse = (line, code) => {
  process.stderr.write(`file scanner: ${line}\n`);
  return code;
};
/** The class only: a driver's message can carry the login's address. */
const nameOf = (error) => error?.constructor?.name ?? 'unknown';

async function rounds(scanner, once, stopping) {
  let failed = false;
  while (!stopping.aborted) {
    let found = false;
    try {
      // oxlint-disable-next-line no-await-in-loop -- one round at a time
      found = await scanner.round();
      failed = false;
    } catch (error) {
      say(`the round failed (${nameOf(error)})`);
      failed = true;
    }
    if (once) break;
    // oxlint-disable-next-line no-await-in-loop -- the interval between two looks
    if (!found) await sleep(LOOK_MS, undefined, { signal: stopping }).catch(() => {});
  }
  return once && failed ? 4 : 0;
}

export async function main(argv, env) {
  const settings = fileScannerSettings(env);
  if (settings === 'off') {
    say('off');
    return 0;
  }
  if ('problem' in settings) return refuse(settings.problem, 2);
  let source;
  try {
    source = createObjectSource(settings.issuer, settings.gateSecret);
  } catch (error) {
    return refuse(error.message, 2);
  }
  const connection = connectScanner(settings.database);
  const stop = new AbortController();
  for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => stop.abort());
  try {
    const database = scanDatabase(connection, settings.businesses);
    let problem;
    try {
      problem = await database.loginProblem();
    } catch (error) {
      return refuse(`the database did not answer (${nameOf(error)})`, 1);
    }
    if (problem !== undefined) return refuse(problem, 2);
    const scanner = createFileScanner({
      businesses: settings.businesses,
      database,
      engine: createEngine(),
      source,
      say,
      ping: async () => await ping(settings.heartbeat),
    });
    return await rounds(scanner, argv.includes('--once'), stop.signal);
  } finally {
    await connection.close();
  }
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2), process.env);
