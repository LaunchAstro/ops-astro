// SPDX-License-Identifier: AGPL-3.0-only
//
// Waits beside one test run and removes that run's labelled containers and
// networks once its process is gone (test-networks.ts, #3747). Its input ends
// when the run closes it with "done", or when the run's process ends in any
// way at all.
import { setTimeout as pause } from 'node:timers/promises';
import { removeRun } from './test-networks.ts';

// A docker command the run had started can outlive it and still make a
// network, so the watcher stays until it has found nothing for this long.
const QUIET_MS = 20_000;
const LIMIT_MS = 10 * 60_000;

const id = process.argv[2] ?? '';
if (!/^[0-9a-f]{16}$/u.test(id)) throw new Error('test networks watcher: no run id');

let said = '';
for await (const piece of process.stdin) said += String(piece);

if (said !== 'done') {
  const end = Date.now() + LIMIT_MS;
  let quietSince = Date.now();
  while (Date.now() < end && Date.now() - quietSince < QUIET_MS) {
    const { found, left } = removeRun(id);
    if (found > 0 || left.length > 0) quietSince = Date.now();
    // oxlint-disable-next-line no-await-in-loop -- one look after another
    await pause(500);
  }
}
