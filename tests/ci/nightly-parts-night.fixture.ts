// SPDX-License-Identifier: AGPL-3.0-only
// The fake M5 tests/ci/nightly-parts-*.test.ts
// run scripts/ops/nightly-parts.sh on (#3665, #3750): fakes on PATH for git, pnpm, docker, gh, sysctl (load), node (`-e`
// passes through), sleep (moves a clock) and date (`+%s` reads it).
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import {
  HANG,
  HOLDER,
  LOOK,
  RACE,
  SCAN,
  STUCK,
  takeSlots,
  TICK,
  WAITS,
  nightLog,
  read,
} from './nightly-parts-faults.fixture.ts';

const repo = resolve(import.meta.dirname, '../..');
const script = join(repo, 'scripts/ops/nightly-parts.sh');
export const SHA = 'abc1234abc1234abc1234abc1234abc1234abc12';
// 02:00 local on 24 December 2026, the LaunchAgent's start.
const START = Math.floor(new Date(2026, 11, 24, 2, 0, 0).getTime() / 1000);
const PLAN = { parts: { 'tests/a.test.ts': 2, 'tests/b.test.ts': 2 } };

type ScanStep = 'content' | 'secrets';

export type Night = {
  load?: string;
  /** Load the fake runner sets after the first part, as a round starting would. */
  loadAfterFirstPart?: string;
  /** A round takes its listed lock while the first part runs. */
  lockAfterFirstPart?: boolean;
  /** A held lock planted before the run: 'shared' or 'listed' (in locks.conf). */
  lock?: 'shared' | 'listed';
  /** The listed lock's place under HOME. */
  lockIn?: string;
  /** Fake-clock seconds after START at which the planted lock goes. */
  releaseAfter?: number;
  /** A part the fake runner fails, or holds past its limit: "<suite>#i/k". */
  failPart?: string;
  hangPart?: string;
  /** A history scan step that fails, or never returns and ignores TERM (#3750). */
  failScan?: ScanStep;
  hangScan?: ScanStep;
  /** A round takes its listed lock while the first scan step runs. */
  lockDuringScan?: boolean;
  /** Fake-clock time the first scan step takes, in seconds. */
  scanSeconds?: number;
  /** A clean-up step that never returns and ignores TERM. */
  hangCleanup?: 'remove' | 'prune';
  /**
   * An outside command, by a part of its line, that never returns and leaves a
   * process outside its group holding its output, as one that outlives KILL does.
   */
  hangCall?: string;
  /** An outside command during which the night is told to stop, and that then never returns. */
  stopDuring?: string;
  /**
   * During the first scan step the night's lock is taken away. A round takes it and
   * the slot and stays; or takes it and ends at releaseAfter; or nobody takes it; or
   * a round takes it just as the night wants it back, and ends at releaseAfter.
   */
  lockLost?: 'stays' | 'ends' | 'gone' | 'race';
  slotsTaken?: boolean;
  /** No clone yet: git clone works, fails or never returns. */
  noClone?: 'ok' | 'fail' | 'hang';
  /** The clone's folder under HOME, when it is not the script's default. */
  cloneIn?: string;
  /** The one folder setting (NIGHTLY_ROOT) under HOME, when it is set. */
  rootIn?: string;
  gh?: 'ok' | 'fail';
  /** What the look at Docker finds (#3752): frozen all night, until the scan is over, or from the first part on. */
  docker?: 'frozen' | 'wakes' | 'freezes';
  env?: Record<string, string>;
};

type Result = {
  status: number | null;
  log: string;
  calls: string;
  home: string;
  /** What the run took on the fake clock. */
  seconds: number;
  /** And on the real one. */
  realMs: number;
  /** Every outside command the run started: its folder, name and arguments. */
  argv: string[];
};

type Paths = { calls: string; clock: string; load: string; argv: string };

// The machine: a clock sleep moves, a load, and quiet git, pnpm and docker.
const machine = ({ calls, clock, load }: Paths, put: (name: string, body: string) => void) => {
  put('date', `[ "$*" = "+%s" ] && { cat "${clock}"; exit 0; }\nexec /bin/date "$@"`);
  put(
    'sleep',
    `${WAITS(calls)}
${TICK(clock)}
[ -n "\${RELEASE_AT:-}" ] && [ "$t" -ge "$RELEASE_AT" ] && [ -d "$RELEASE_DIR" ] && [ ! -e "$HOME/released" ] && { rm -rf "$RELEASE_DIR"; : >"$HOME/released"; }
exit 0`,
  );
  put('mkdir', RACE);
  put('sysctl', `echo "{ $(cat "${load}") 1.00 1.00 }"`);
  put('pnpm', 'exit 0');
  put('docker', `case "$1" in run) echo cid-fake ;; port) echo 127.0.0.1:55432 ;; esac\nexit 0`);
  put(
    'git',
    `[ "$1" = -C ] && shift 2
case "$1" in
clone) for dest; do :; done
  case "$CLONE_MODE" in fail) echo 'fatal: unable to access' >&2; exit 128 ;; hang) mkdir -p "$dest"; ${STUCK} ;; esac
  echo "GIT $*" >>"${calls}"; mkdir -p "$dest" ;;
fetch) echo GIT fetch >>"${calls}" ;;
rev-parse) echo ${SHA} ;;
worktree) if [ "$2" = add ]; then wt=$5; mkdir -p "$wt/tests/db" "$wt/scripts/gate"
  cp "$FAKE_PLAN" "$wt/tests/db/shard-plan.json"; cp "$FAKE_SCAN" "$wt/scripts/gate/full-history.sh"
  else
    held=free; [ -d "$HOME/.local/state/m5-heavy/lock" ] && held=held
    slot=free; [ -d "$HOME/.oa-gate-slots/slot-1" ] && slot=held
    echo "CLEAN $2 shared-lock=$held slot=$slot" >>"${calls}"
    [ "$2" = "\${HANG_CLEANUP:-}" ] && { ${STUCK}; }
    [ "$2" = remove ] && rm -rf "$4"
  fi ;;
esac
exit 0`,
  );
};

// The runner: --list names the shard's one part; a run records itself.
const runner = ({ calls, load }: Paths, put: (name: string, body: string) => void) => {
  put(
    'node',
    `[ "$1" = -e ] && exec "$REAL_NODE" "$@"
${LOOK(calls)}
suite=$(sed -E 's/.*\\["([^"]+)".*/\\1/' "$(echo "$@" | sed -E 's/.*--manifest ([^ ]+).*/\\1/')")
shard=$(echo "$@" | sed -E 's/.*--shard ([^ ]+).*/\\1/')
case " $* " in *" --list "*) echo "$suite#$shard"; exit 3 ;; esac
held=free; [ -d "$HOME/.local/state/m5-heavy/lock" ] && held=held
echo "RUN $suite#$shard shared-lock=$held" >>"${calls}"
${HOLDER(calls)}
[ -n "\${LOAD_AFTER:-}" ] && echo "$LOAD_AFTER" >"${load}"
# A round taking its lock while the part runs, once.
if [ -n "\${LOCK_AFTER:-}" ] && [ ! -e "$LOCK_AFTER.once" ]; then
  mkdir -p "$LOCK_AFTER" "$LOCK_AFTER.once"; echo "OA-Merge round run pid=$$" >"$LOCK_AFTER/holder"
fi
if [ "$suite#$shard" = "\${FAIL_PART:-}" ]; then
  [ -n "\${NO_ASSERTION:-}" ] && { echo 'db-conformance: 1 problem(s)'; exit 1; }
  echo "db-conformance: failed assertion in $suite [$shard]"
  echo "  a named case"
  echo "AssertionError: expected 'SCOPE_NOT_GRANTED' to be 'ok'"
  exit 1
fi
[ "$suite#$shard" = "\${HANG_PART:-}" ] && { echo $$ >"$HOME/stuck"; /bin/sleep 30; }
exit 0`,
  );
};

const fakes = (bin: string, scratch: string): Paths => {
  const argv = join(scratch, 'argv');
  const put = (name: string, body: string) =>
    writeFileSync(
      join(bin, name),
      `#!/bin/bash\necho "$PWD ${name} $*" >>"${argv}"\n${name === 'date' || name === 'sleep' ? '' : HANG(name)}${body}\n`,
      {
        mode: 0o755,
      },
    );
  const paths = {
    calls: join(scratch, 'calls'),
    clock: join(scratch, 'clock'),
    load: join(scratch, 'load'),
    argv,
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
  const roundLock = join(home, opts.lockIn ?? 'round/oa4-heavy');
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

type Places = Record<'home' | 'bin' | 'plan' | 'scan' | 'clone' | 'planted' | 'logs', string>;

// What the script and its fakes read: this machine's environment, pointed at the fake one.
const nightEnv = (opts: Night, at: Places): Record<string, string> => {
  const { home, bin, plan, scan, clone, planted, logs } = at;
  return {
    ...process.env,
    HOME: home,
    PATH: `${bin}:${process.env['PATH'] ?? ''}`,
    REAL_NODE: process.execPath,
    FAKE_PLAN: plan,
    FAKE_SCAN: scan,
    FAIL_SCAN: opts.failScan ?? '',
    HANG_SCAN: opts.hangScan ?? '',
    SCAN_SECONDS: String(opts.scanSeconds ?? 0),
    LOCK_DURING_SCAN: opts.lockDuringScan ? planted : '',
    HANG_CALL: opts.hangCall ?? '',
    STOP_DURING: opts.stopDuring ?? '',
    LOCK_LOST: opts.lockLost ?? '',
    HANG_CLEANUP: opts.hangCleanup ?? '',
    // Empty means the script's own default, whatever this machine's environment says.
    NIGHTLY_CLONE: opts.cloneIn ? clone : '',
    CLONE_MODE: opts.noClone ?? 'ok',
    NIGHTLY_LOGS: logs,
    NIGHTLY_GH_USER: 'nightly-bot',
    // Ten fake minutes of waiting, not four hours: the script's default is 06:00.
    NIGHTLY_DEADLINE: '02:10',
    GH_MODE: opts.gh ?? 'ok',
    DOCKER_STATE: opts.docker ?? 'ok',
    NIGHTLY_ROOT: opts.rootIn ? join(home, opts.rootIn) : '',
    LOAD_AFTER: opts.loadAfterFirstPart ?? '',
    LOCK_AFTER: opts.lockAfterFirstPart ? planted : '',
    FAIL_PART: opts.failPart ?? '',
    HANG_PART: opts.hangPart ?? '',
    RELEASE_AT: opts.releaseAfter === undefined ? '' : String(START + opts.releaseAfter),
    RELEASE_DIR: opts.lockLost ? join(home, '.local/state/m5-heavy/lock') : planted,
    ...opts.env,
  };
};

const night = (opts: Night = {}, again = false): Result => {
  const home = mkdtempSync(join(tmpdir(), 'nightly-wait-'));
  const bin = join(home, 'bin');
  mkdirSync(bin);
  const { calls, clock, load, argv } = fakes(bin, home);
  writeFileSync(clock, `${String(START)}\n`);
  writeFileSync(load, `${opts.load ?? '2.00'}\n`);
  const plan = join(home, 'plan.json');
  writeFileSync(plan, JSON.stringify(PLAN));
  const scan = join(home, 'scan.sh');
  writeFileSync(scan, SCAN(calls, clock));
  const planted = plantLocks(home, opts);
  if (opts.slotsTaken) takeSlots(home);
  const clone = join(home, opts.cloneIn ?? '.local/state/ops-astro-nightly-parts/clone');
  if (!opts.noClone) mkdirSync(clone, { recursive: true });
  const logs = join(home, 'logs');
  const env = nightEnv(opts, { home, bin, plan, scan, clone, planted, logs });
  const go = () => spawnSync('bash', [script], { encoding: 'utf8', env, timeout: 60_000 });
  const began = Date.now();
  let done = go();
  const realMs = Date.now() - began;
  if (again) {
    writeFileSync(clock, `${String(START + 600)}\n`);
    done = go();
  }
  const seconds = Number(read(clock)) - START;
  return {
    status: done.status,
    log: nightLog(logs, done),
    calls: read(calls),
    home,
    seconds,
    realMs,
    argv: read(argv).split('\n'),
  };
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
