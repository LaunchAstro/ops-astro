#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// A configurable executable that leaves a real descendant for the runner to stop.
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

if (process.argv[2] === 'login') {
  process.stderr.write('Logged in using ChatGPT\n');
  process.exit(0);
}
const home = process.env.CODEX_HOME;
const { execWrapper: mode = 'wait' } = JSON.parse(readFileSync(join(home, 'fake.json'), 'utf8'));
const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30_000)'], { stdio: 'ignore' });
writeFileSync(join(home, 'wrapper.pid'), String(process.pid));
writeFileSync(join(home, 'descendant.pid'), String(child.pid));
process.stdin.resume();
process.stdin.on('end', () => {
  if (mode === 'answer') {
    process.stdout.write(
      `${JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'Done.' } })}\n` +
        `${JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 1, output_tokens: 1 } })}\n`,
    );
    process.exit(0);
  }
  if (mode === 'malformed') {
    process.stdout.write('unreadable\n');
    process.exit(0);
  }
  if (mode === 'oversized') process.stdout.write('x'.repeat(2 * 1024 * 1024));
});
setTimeout(() => process.exit(0), 30_000);
