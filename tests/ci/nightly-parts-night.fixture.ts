// SPDX-License-Identifier: AGPL-3.0-only
// The fake M5 tests/ci/nightly-parts-wait.test.ts runs scripts/ops/nightly-parts.sh on
// (#3665): fakes on PATH for git, pnpm, docker, gh, sysctl (load), node (`-e`
// passes through), sleep (moves a clock) and date (`+%s` reads it).
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const repo = resolve(import.meta.dirname, '../..');
const script = join(repo, 'scripts/ops/nightly-parts.sh');
export const SHA = 'abc1234abc1234abc1234abc1234abc1234abc12';
// 02:00 local on 24 December 2026, the LaunchAgent's start.
const START = Math.floor(new Date(2026, 11, 24, 2, 0, 0).getTime() / 1000);
const PLAN = { parts: { 'tests/a.test.ts': 2, 'tests/b.test.ts': 2 } };

export type Night = {
  load?: string;
  /** Load the fake runner sets after the first part, as a round starting would. */
  loadAfterFirstPart?: string;
  /** A round takes its listed lock while the first part runs. */
  lockAfterFirstPart?: boolean;
  /** A held lock planted before the run: 'shared' or 'listed' (in locks.conf). */
  lock?: 'shared' | 'listed';
  /** Fake-clock seconds after START at which the planted lock goes. */
  releaseAfter?: number;
  /** A part the fake runner fails, or holds past its limit: "<suite>#i/k". */
  failPart?: string;
  hangPart?: string;
  gh?: 'ok' | 'fail';
  env?: Record<string, string>;
};

type Result = { status: number | null; log: string; calls: string; home: string };

const read = (path: string) => (existsSync(path) ? readFileSync(path, 'utf8') : '');
// The night's log, or what the script printed before it had one.
const nightLog = (logs: string, done: { stdout: string; stderr: string }) => {
  const day = (existsSync(logs) ? readdirSync(logs) : []).find(
    (name) => name.endsWith('.log') && !name.includes('history'),
  );
  return day ? read(join(logs, day)) : done.stdout + done.stderr;
};

type Paths = { calls: string; clock: string; load: string };

// The machine: a clock sleep moves, a load, and quiet git, pnpm and docker.
const machine = ({ calls, clock, load }: Paths, put: (name: string, body: string) => void) => {
  put('date', `[ "$*" = "+%s" ] && { cat "${clock}"; exit 0; }\nexec /bin/date "$@"`);
  put(
    'sleep',
    `t=$(( $(cat "${clock}") + \${1%%.*} )); echo $t >"${clock}"
[ -n "\${RELEASE_AT:-}" ] && [ "$t" -ge "$RELEASE_AT" ] && rm -rf "$RELEASE_DIR"
exit 0`,
  );
  put('sysctl', `echo "{ $(cat "${load}") 1.00 1.00 }"`);
  put('pnpm', 'exit 0');
  put('docker', `case "$1" in run) echo cid-fake ;; port) echo 127.0.0.1:55432 ;; esac\nexit 0`);
  put(
    'git',
    `[ "$1" = -C ] && shift 2
case "$1" in
fetch) echo GIT fetch >>"${calls}" ;;
rev-parse) echo ${SHA} ;;
worktree) if [ "$2" = add ]; then wt=$5; mkdir -p "$wt/tests/db" "$wt/scripts/gate"
  cp "$FAKE_PLAN" "$wt/tests/db/shard-plan.json"; echo 'exit 0' >"$wt/scripts/gate/full-history.sh"
  elif [ "$2" = remove ]; then rm -rf "$4"; fi ;;
esac
exit 0`,
  );
};

// The runner: --list names the shard's one part; a run records itself.
const runner = ({ calls, load }: Paths, put: (name: string, body: string) => void) => {
  put(
    'node',
    `[ "$1" = -e ] && exec "$REAL_NODE" "$@"
suite=$(sed -E 's/.*\\["([^"]+)".*/\\1/' "$(echo "$@" | sed -E 's/.*--manifest ([^ ]+).*/\\1/')")
shard=$(echo "$@" | sed -E 's/.*--shard ([^ ]+).*/\\1/')
case " $* " in *" --list "*) echo "$suite#$shard"; exit 3 ;; esac
held=free; [ -d "$HOME/.local/state/m5-heavy/lock" ] && held=held
echo "RUN $suite#$shard shared-lock=$held" >>"${calls}"
[ -n "\${LOAD_AFTER:-}" ] && echo "$LOAD_AFTER" >"${load}"
# A round taking its lock while the part runs, once.
if [ -n "\${LOCK_AFTER:-}" ] && [ ! -e "$LOCK_AFTER.once" ]; then
  mkdir -p "$LOCK_AFTER" "$LOCK_AFTER.once"; echo "OA-Merge round run pid=$$" >"$LOCK_AFTER/holder"
fi
if [ "$suite#$shard" = "\${FAIL_PART:-}" ]; then
  echo "db-conformance: failed assertion in $suite [$shard]"
  echo "  a named case"
  echo "AssertionError: expected 'SCOPE_NOT_GRANTED' to be 'ok'"
  exit 1
fi
[ "$suite#$shard" = "\${HANG_PART:-}" ] && /bin/sleep 30
exit 0`,
  );
};

const fakes = (bin: string, scratch: string): Paths => {
  const put = (name: string, body: string) =>
    writeFileSync(join(bin, name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
  const paths = {
    calls: join(scratch, 'calls'),
    clock: join(scratch, 'clock'),
    load: join(scratch, 'load'),
  };
  machine(paths, put);
  runner(paths, put);
  const { calls } = paths;
  put(
    'gh',
    `{ printf 'CALL'; printf ' [%s]' "$@"; echo; } >>"${calls}"
for a in "$@"; do [ -f "$a" ] && { echo BODY; cat "$a"; } >>"${calls}"; done
case "$1 $2" in
"auth token") echo fake-token; exit 0 ;;
"issue list") echo '[]'; exit 0 ;;
"issue create") [ "$GH_MODE" = fail ] && { echo 'HTTP 403: Forbidden' >&2; exit 1; }
  echo https://github.com/LaunchAstro/ops-astro/issues/9001 ;;
esac
exit 0`,
  );
  return paths;
};

// The heavy-lock folder, its locks.conf naming a round's lock, and the planted lock.
const plantLocks = (home: string, opts: Night): string => {
  const heavy = join(home, '.local/state/m5-heavy');
  mkdirSync(heavy, { recursive: true });
  const roundLock = join(home, 'round/oa4-heavy');
  writeFileSync(join(heavy, 'locks.conf'), `# round locks\n${roundLock}\n`);
  const planted = opts.lock === 'shared' ? join(heavy, 'lock') : roundLock;
  if (opts.lock) {
    mkdirSync(planted, { recursive: true });
    writeFileSync(
      join(planted, 'holder'),
      `${opts.env?.['HOLDER'] ?? 'OA-Merge 2026-12-23T16:00:00Z'}\n`,
    );
  }
  return planted;
};

const night = (opts: Night = {}, again = false): Result => {
  const home = mkdtempSync(join(tmpdir(), 'nightly-wait-'));
  const bin = join(home, 'bin');
  mkdirSync(bin);
  const { calls, clock, load } = fakes(bin, home);
  writeFileSync(clock, `${String(START)}\n`);
  writeFileSync(load, `${opts.load ?? '2.00'}\n`);
  const plan = join(home, 'plan.json');
  writeFileSync(plan, JSON.stringify(PLAN));
  const planted = plantLocks(home, opts);
  mkdirSync(join(home, 'clone'));
  const logs = join(home, 'logs');
  const env: Record<string, string> = {
    ...process.env,
    HOME: home,
    PATH: `${bin}:${process.env['PATH'] ?? ''}`,
    REAL_NODE: process.execPath,
    FAKE_PLAN: plan,
    NIGHTLY_CLONE: join(home, 'clone'),
    NIGHTLY_LOGS: logs,
    NIGHTLY_GH_USER: 'nightly-bot',
    // Ten fake minutes of waiting, not four hours: the script's default is 06:00.
    NIGHTLY_DEADLINE: '02:10',
    GH_MODE: opts.gh ?? 'ok',
    LOAD_AFTER: opts.loadAfterFirstPart ?? '',
    LOCK_AFTER: opts.lockAfterFirstPart ? planted : '',
    FAIL_PART: opts.failPart ?? '',
    HANG_PART: opts.hangPart ?? '',
    RELEASE_AT: opts.releaseAfter === undefined ? '' : String(START + opts.releaseAfter),
    RELEASE_DIR: planted,
    ...opts.env,
  };
  const go = () => spawnSync('bash', [script], { encoding: 'utf8', env, timeout: 60_000 });
  let done = go();
  if (again) {
    writeFileSync(clock, `${String(START + 600)}\n`);
    done = go();
  }
  return { status: done.status, log: nightLog(logs, done), calls: read(calls), home };
};
export const withNight = (opts: Night, check: (r: Result) => void, again = false): void => {
  const r = night(opts, again);
  try {
    check(r);
  } finally {
    rmSync(r.home, { recursive: true, force: true });
  }
};
export const ran = (calls: string): string[] =>
  calls.split('\n').filter((line) => line.startsWith('RUN '));
