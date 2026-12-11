// SPDX-License-Identifier: AGPL-3.0-only
import { spawn, spawnSync } from 'node:child_process';

const worker = import.meta.filename;
const maxOutput = 64 * 1024 * 1024;

function limit(value, fallback, maximum) {
  if (value === undefined) return fallback;
  if (!/^[1-9][0-9]*$/u.test(String(value))) throw new Error('history Git limits invalid');
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number > maximum)
    throw new Error('history Git limits invalid');
  return number;
}

export class HistoryGitBoundError extends Error {}

export function historyGitLimits() {
  return {
    timeoutMs: limit(process.env.HISTORY_GIT_TIMEOUT_MS, 30000, 600000),
    maxBytes: limit(process.env.HISTORY_GIT_MAX_BYTES, maxOutput, maxOutput),
  };
}

// A supervisor owns the deadline while the caller keeps its synchronous API.
// Node's synchronous timeout alone can wait forever on a descendant's pipes.
export function runHistoryGit(args, { cwd, input, ...limits }) {
  const timeoutMs = limit(limits.timeoutMs, 30000, 600000);
  const maxBytes = limit(limits.maxBytes, maxOutput, maxOutput);
  const result = spawnSync(
    process.execPath,
    [
      worker,
      '--worker',
      String(timeoutMs),
      String(maxBytes),
      JSON.stringify(['--no-replace-objects', ...args]),
    ],
    { cwd, input, stdio: 'pipe', maxBuffer: maxOutput },
  );
  const operation = ['rev-parse', 'rev-list', 'cat-file', 'ls-tree', 'merge-base'].includes(args[0])
    ? args[0]
    : 'read';
  if (result.error || result.status !== 0) {
    const reason =
      result.status === 124
        ? 'timed out'
        : result.status === 125
          ? 'output limit exceeded'
          : 'failed';
    const ErrorType = [124, 125].includes(result.status) ? HistoryGitBoundError : Error;
    throw new ErrorType(`history Git ${operation} ${reason}`);
  }
  return result.stdout;
}

function supervise() {
  const timeoutMs = limit(process.argv[3], undefined, 600000);
  const maxBytes = limit(process.argv[4], undefined, maxOutput);
  const args = JSON.parse(process.argv[5]);
  const child = spawn('git', args, { detached: true, stdio: 'pipe' });
  let finished = false;
  let bytes = 0;
  const chunks = [];
  const finish = (status) => {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    // The group remains ours after Git exits while descendants hold its pipes.
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch (error) {
      if (error.code !== 'ESRCH') status = 1;
    }
    child.stdin.destroy();
    child.stdout.destroy();
    child.stderr.destroy();
    process.stdin.destroy();
    if (status === 0) process.stdout.end(Buffer.concat(chunks), () => process.exit(0));
    else process.exit(status);
  };
  const timer = setTimeout(() => finish(124), timeoutMs);
  const consume = (chunk, keep) => {
    bytes += chunk.length;
    if (bytes > maxBytes) finish(125);
    else if (keep) chunks.push(chunk);
  };
  child.stdout.on('data', (chunk) => consume(chunk, true));
  child.stderr.on('data', (chunk) => consume(chunk, false));
  child.on('error', () => finish(1));
  child.on('close', (code) => finish(code === 0 ? 0 : 1));
  // A Git failure may close stdin early. Its close status still decides refusal.
  child.stdin.on('error', () => {});
  process.stdin.pipe(child.stdin);
  process.on('SIGTERM', () => finish(1));
  process.on('SIGINT', () => finish(1));
}

if (process.argv[1] === worker && process.argv[2] === '--worker') supervise();
