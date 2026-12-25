// SPDX-License-Identifier: AGPL-3.0-only
// #3750: the faults nightly-parts-night.fixture.ts can put in its fake M5, as shell
// for its stand-ins, and what the cases look at afterwards.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect } from 'vitest';

// A process that shrugs off TERM and does not return while a limit is watched. It
// ends by itself after 20 real seconds, so a script with no limit leaves none behind.
export const STUCK = `echo $$ >"$HOME/stuck"; trap '' TERM; for _ in $(seq 20); do /bin/sleep 1; done`;

const LOCK = '$HOME/.local/state/m5-heavy/lock';
const ROUND = `echo "OA-Merge round run pid=1" >"${LOCK}/holder"`;
/** Records who holds the shared lock while a step runs. */
export const HOLDER = (calls: string): string =>
  `echo "HOLDER $(cat "${LOCK}/holder" 2>/dev/null || echo nobody)" >>"${calls}"`;
/**
 * The fake clock. A wait of the night's own (a minute) moves it; a look at whether a
 * command has ended moves it only while a stand-in is stuck, so a slow machine can
 * never bring a healthy command to its limit.
 */
export const TICK = (clock: string): string => `t=$(cat "${clock}")
if [ "$1" = 60 ] || kill -0 "$(cat "$HOME/stuck" 2>/dev/null || echo none)" 2>/dev/null; then
  t=$(( t + \${1%%.*} )); echo $t >"${clock}"
fi`;
/** Records whether the shared lock is there while the night waits its minute. */
export const WAITS = (calls: string): string =>
  `[ "$1" = 60 ] && { [ -d "${LOCK}" ] && echo "WAIT held" || echo "WAIT free"; } >>"${calls}"`;
/** After a "race", a round makes the lock just before the night's own mkdir, once. */
export const RACE: string = `[ "$*" = "${LOCK}" ] && [ -e "$HOME/race" ] && { rm "$HOME/race"; /bin/mkdir "$1"; ${ROUND}; }
exec /bin/mkdir "$@"`;

// The hangCall and stopDuring commands. The stop goes to the pid the night's own lock names.
export const HANG = (name: string): string => `case "${name} $*" in
*"\${HANG_CALL:-none such}"*) set -m; /bin/sleep 25 & set +m; ${STUCK} ;;
*"\${STOP_DURING:-none such}"*) kill -TERM "$(sed 's/.*pid=//' "$HOME/.local/state/m5-heavy/lock/holder")"; ${STUCK} ;;
esac
`;

// scripts/ops/docker-ready.mjs: a start goes to the stand-in docker; a look is recorded and
// answers as the night's `docker` option says.
export const LOOK = (calls: string): string => `case "$1" in */scripts/ops/docker-ready.mjs)
  shift
  if [ "$1" = --start ]; then
    shift
    case "$DOCKER_STATE $(grep -c '^RUN' "${calls}")" in "freezes "[1-9]*) exit 75 ;; esac
    exec docker "$@"
  fi
  seen="$(grep -c '^LOOK' "${calls}" 2>/dev/null) $(grep -c '^RUN' "${calls}" 2>/dev/null)"
  echo "LOOK $*" >>"${calls}"
  case "$DOCKER_STATE $seen" in "frozen "* | "wakes 0 "* | "freezes "*" "[1-9]*)
    echo 'docker-ready: DOCKER FROZEN: a stand-in' >&2; exit 75 ;;
  esac
  exit 0 ;;
esac`;

// The checkout's scripts/gate/full-history.sh: records the step and the lock it ran under.
export const SCAN = (calls: string, clock: string): string => `step=\${3:-both}
echo "SCAN $step" >>"${calls}"
${HOLDER(calls)}
[ -n "\${HANG_SCAN:-}" ] && case "$step" in both | "$HANG_SCAN") ${STUCK} ;; esac
if [ "$step" = content ]; then
  lock=$HOME/.local/state/m5-heavy/lock slot=$HOME/.oa-gate-slots/slot-1
  case "\${LOCK_LOST:-}" in
  stays) rm -rf "$lock" "$slot"; mkdir "$lock" "$slot"; echo 1 >"$slot/pid"; ${ROUND} ;;
  ends) rm -rf "$lock"; mkdir "$lock"; ${ROUND} ;;
  gone) rm -rf "$lock" ;;
  race) rm -rf "$lock"; : >"$HOME/race" ;;
  esac
  echo $(( $(cat "${clock}") + SCAN_SECONDS )) >"${clock}"
  [ -n "\${LOCK_DURING_SCAN:-}" ] && { mkdir -p "$LOCK_DURING_SCAN"; echo "OA-Merge round run" >"$LOCK_DURING_SCAN/holder"; }
fi
[ "$step" = "\${FAIL_SCAN:-}" ] && { echo 'a private finding'; exit 1; }
exit 0
`;

// Whether the night let go of the shared lock and its slot.
export const free = (home: string): void => {
  expect(existsSync(join(home, '.local/state/m5-heavy/lock'))).toBe(false);
  expect(existsSync(join(home, '.oa-gate-slots/slot-1'))).toBe(false);
};
export const lines = (calls: string, word: string): string[] =>
  calls.split('\n').filter((line) => line.startsWith(`${word} `));

/** All three gate slots, held by a process that is alive: this one. */
export const takeSlots = (home: string): void => {
  for (const slot of ['slot-1', 'slot-2', 'slot-3']) {
    mkdirSync(join(home, '.oa-gate-slots', slot), { recursive: true });
    writeFileSync(join(home, '.oa-gate-slots', slot, 'pid'), `${String(process.pid)}\n`);
  }
};

export const read = (path: string): string => (existsSync(path) ? readFileSync(path, 'utf8') : '');
// The night's log, or what the script printed before it had one.
export const nightLog = (logs: string, done: { stdout: string; stderr: string }): string => {
  const day = (existsSync(logs) ? readdirSync(logs) : []).find(
    (name) => name.endsWith('.log') && !name.includes('history'),
  );
  return day ? read(join(logs, day)) : done.stdout + done.stderr;
};
