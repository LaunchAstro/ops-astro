// SPDX-License-Identifier: AGPL-3.0-only
// #3750: the faults nightly-parts-night.fixture.ts can put in its fake M5, as shell
// for its stand-ins, and what the cases look at afterwards.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { expect } from 'vitest';

// A process that shrugs off TERM and does not return while a limit is watched. It
// ends by itself after 20 real seconds, so a script with no limit leaves none behind.
export const STUCK = `trap '' TERM; for _ in $(seq 20); do /bin/sleep 1; done`;

// The hangCall and stopDuring commands. The stop goes to the pid the night's own lock names.
export const HANG = (name: string): string => `case "${name} $*" in
*"\${HANG_CALL:-none such}"*) set -m; /bin/sleep 25 & set +m; ${STUCK} ;;
*"\${STOP_DURING:-none such}"*) kill -TERM "$(sed 's/.*pid=//' "$HOME/.local/state/m5-heavy/lock/holder")"; ${STUCK} ;;
esac
`;

// The checkout's scripts/gate/full-history.sh: records the step and the lock it ran under.
export const SCAN = (calls: string, clock: string): string => `step=\${3:-both}
echo "SCAN $step" >>"${calls}"
[ -n "\${HANG_SCAN:-}" ] && case "$step" in both | "$HANG_SCAN") ${STUCK} ;; esac
if [ "$step" = content ]; then
  if [ -n "\${ROUND_TAKES_OVER:-}" ]; then
    lock=$HOME/.local/state/m5-heavy/lock slot=$HOME/.oa-gate-slots/slot-1
    rm -rf "$lock" "$slot"; mkdir "$lock" "$slot"
    echo "OA-Merge round run pid=1" >"$lock/holder"; echo 1 >"$slot/pid"
  fi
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
