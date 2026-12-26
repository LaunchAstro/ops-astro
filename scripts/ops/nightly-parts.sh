#!/bin/bash
# SPDX-License-Identifier: AGPL-3.0-only
# nightly-parts.sh: the suites tests/db/shard-plan.json splits into parts, run
# on main's head on the M5 every night (#2302); the fast gate skips them and
# pull requests run no full CI. deploy/m5/ops-astro-nightly-parts.plist starts
# it at 02:00; scripts/ops/README.md says what it does and how to install it.
# It runs only while the M5 is free (#3665): before the night and before each
# part it waits until no heavy lock is held and the 1-minute load is under 12,
# and it defers the rest of the night if it is still waiting at the deadline.
# Round test runs come first (Q80): a lock taken while a part runs pauses the
# night after that part, which is never killed for it.
# No step can hold the night for good (#3750): every outside command runs under
# a limit, the history scan steps wait and defer like the parts, clean-up lets
# go of the lock and the slot first, and nothing it runs works from a folder
# macOS guards, where a privacy prompt would block it until someone clicks.
# A frozen Docker is named within a minute and never read as a red part (#3752).
# Exit 0 when every part passed or the night was deferred; 1 when a part was
# red; 2 when the run could not start; 3 when a red part could not be reported.
# Usage: nightly-parts.sh [--list <repo> | --file-issue <suite> <log> <sha>]
set -uo pipefail

REPO=LaunchAstro/ops-astro
LABEL=nightly-parts
# The digest ci.yml's `database conformance` and the fast gate pin: postgres:17-alpine.
PG_IMAGE=postgres@sha256:b0f9560a2de083e2cc7382e75f808c7381a32852a7ec49117deedb300e552b24
# The one setting for where the night works: its clone, its checkout and so what
# its containers mount. Unset, they are where they always were. Never a place
# under Desktop, Documents or Downloads. NIGHTLY_CLONE moves the clone alone.
ROOT=${NIGHTLY_ROOT:-}
CLONE=${NIGHTLY_CLONE:-${ROOT:-$HOME/.local/state/ops-astro-nightly-parts}/clone}
CHECKOUTS=${ROOT:+$ROOT/checkouts}
CHECKOUTS=${CHECKOUTS:-$HOME/trials}
LOGS=${NIGHTLY_LOGS:-$HOME/Library/Logs/ops-astro-nightly-parts}
SLOTS=$HOME/.oa-gate-slots
MAX_SLOTS=3
# The M5's one heavy lock, shared by every round and this job: a directory a
# heavy job makes to hold it (holder file inside) and removes when done.
# locks.conf beside it lists more lock directories to honour, one a line.
HEAVY=${NIGHTLY_HEAVY_DIR:-$HOME/.local/state/m5-heavy}
SHARED_LOCK=$HEAVY/lock LOCKS_CONF=$HEAVY/locks.conf
# A part starts only under this 1-minute load (the owner's rule: under 12,
# none above 16). Parts run one at a time.
ADMIT_LOAD=${NIGHTLY_ADMIT_LOAD:-12}
# Local time after which the night stops waiting and defers what is left.
DEADLINE=${NIGHTLY_DEADLINE:-06:00}
PART_LIMIT=${NIGHTLY_PART_LIMIT:-2700}
# Seconds one history scan step, one clean-up step, and any other outside
# command may take. The content scan took 45 minutes on 24 December 2026.
SCAN_LIMIT=${NIGHTLY_SCAN_LIMIT:-5400}
CLEANUP_LIMIT=${NIGHTLY_CLEANUP_LIMIT:-300}
STEP_LIMIT=${NIGHTLY_STEP_LIMIT:-900}
# Seconds for one look at whether Postgres answers, for the whole wait, and for
# one gh call: a report is up to seven of those while the lock is held.
PG_TRY=5 PG_WAIT=120 GH_LIMIT=120
# The bot login a standing schedule posts as; the plist names it, never the repo.
GH_USER=${NIGHTLY_GH_USER:-}

RUNNING="" HEARD="" SCRATCH=""
# end_group <pid>: ends the process group this script started under that number;
# 1 when it is still there after KILL.
end_group() {
  kill -TERM -"$1" 2>/dev/null || return 0
  for _ in $(seq 1 10); do kill -0 -"$1" 2>/dev/null || return 0; sleep 1; done
  kill -KILL -"$1" 2>/dev/null
  for _ in $(seq 1 10); do kill -0 -"$1" 2>/dev/null || return 0; sleep 1; done
  return 1
}
# limited <seconds> <command...>: the command in a process group of its own, no
# stdin; its exit code, or 124 once it is past the limit and was ended. One that
# outlives KILL is left behind, never waited for. Never call it inside $( ): the
# shell would wait there for whatever still holds the pipe. Use hear.
limited() {
  local limit=$1 pid t0 tick=0
  shift
  t0=$(date +%s)
  set -m
  ( "$@" ) </dev/null &
  pid=$!
  RUNNING=$pid
  set +m
  while kill -0 "$pid" 2>/dev/null; do
    if [ $(( $(date +%s) - t0 )) -ge "$limit" ]; then
      if end_group "$pid"; then wait "$pid" 2>/dev/null; else echo "nightly-parts: process group $pid outlived KILL; left behind" >&2; fi
      RUNNING=""
      return 124
    fi
    # Quick commands end within the first second.
    if [ $tick -lt 10 ]; then sleep 0.1; tick=$(( tick + 1 )); else sleep 1; fi
  done
  RUNNING=""
  wait "$pid"
}
# hear <seconds> <command...>: limited, with its output in HEARD, by way of a file.
hear() {
  local file rc
  file=$(mktemp "${SCRATCH:-${TMPDIR:-/tmp}}/nightly-heard.XXXXXX") || return 1
  limited "$@" >"$file"; rc=$?
  HEARD=$(cat "$file")
  rm -f "$file"
  return $rc
}
git() { limited "$STEP_LIMIT" command git "$@"; }
# gh as the bot login. The token stays inside the limited command: it is never
# in a file, nor in this shell.
bot_token() { command gh auth token -h github.com -u "$GH_USER" 2>/dev/null; }
bot_login() { [ -n "$(bot_token)" ]; }
# With no token it refuses: gh would post as whoever is signed in here.
as_bot() {
  local token
  token=$(bot_token)
  [ -n "$token" ] && GH_TOKEN=$token command gh "$@"
}

# guarded <path>: a folder macOS asks about before a program may open files in it.
# A link into one counts; its target is read by name, and nothing is opened.
guarded() {
  local place home
  home=$(readlink -f "$HOME" 2>/dev/null)
  for place in "$1" "$(readlink -f "$1" 2>/dev/null)"; do
    case "$place/" in "$HOME/Desktop/"* | "$HOME/Documents/"* | "$HOME/Downloads/"*) return 0 ;; esac
    case "$place/" in "${home:-$HOME}/Desktop/"* | "${home:-$HOME}/Documents/"* | "${home:-$HOME}/Downloads/"*) return 0 ;; esac
  done
  return 1
}

# The split suites, in the plan's order; a plan with none is refused, never a
# green night. With --counts, each line is "<suite> <parts>".
parts() {
  node -e '
    const parts = require(process.argv[1]).parts ?? {};
    const names = Object.keys(parts);
    if (names.length === 0) { console.error("nightly-parts: the shard plan splits no suite"); process.exit(1); }
    console.log(names.map((n) => (process.argv[2] ? `${n} ${parts[n]}` : n)).join("\n"));
  ' "$1/tests/db/shard-plan.json" "${2:-}"
}

# report_failed <suite> <why>: the one line a report that did not land leaves.
report_failed() { echo "NIGHTLY-REPORT FAIL $1: $2"; return 1; }

# file_issue <suite> <log> <sha>: one open issue per suite, found by its exact
# title. RED_PARTS, when set, names the suite's red parts. The bot login may
# not apply labels (it reads the repo only), so the label is added after the
# issue lands and never decides whether it does.
file_issue() {
  local suite=$1 log=$2 sha=$3 title body number url rc
  title="nightly parts: $suite red on main"
  [ -n "$GH_USER" ] || { echo "nightly-parts: NIGHTLY_GH_USER is unset; $suite not reported" >&2; report_failed "$suite" "no bot login"; return 1; }
  limited "$GH_LIMIT" bot_login \
    || { echo "nightly-parts: no gh login for $GH_USER; $suite not reported" >&2; report_failed "$suite" "no gh login"; return 1; }
  body=$(mktemp "${TMPDIR:-/tmp}/nightly-parts-body.XXXXXX")
  {
    echo "The nightly parts run (scripts/ops/nightly-parts.sh, #2302) on the M5 found \`$suite\` red on main at $sha, $(date '+%Y-%m-%d %H:%M %Z')."
    [ -z "${RED_PARTS:-}" ] || { echo; echo "Red parts: $RED_PARTS"; }
    if grep -q '^db-conformance: failed assertion in ' "$log"; then
      echo
      echo 'Failing assertions (part, case, first line of the error):'
      echo
      echo '~~~~text'
      grep -A2 '^db-conformance: failed assertion in ' "$log" | grep -v '^--$' | head -90
      echo '~~~~'
    fi
    echo
    echo "Full log on the M5: \`${LOG:-$log}\`. Its last lines:"
    echo
    echo '~~~~text'
    tail -60 "$log"
    echo '~~~~'
  } | sed "s|$HOME|~|g" >"$body"
  hear "$GH_LIMIT" as_bot issue list -R "$REPO" --state open --search "\"$title\" in:title" --limit 50 --json number,title \
    || { rm -f "$body"; report_failed "$suite" "gh issue list failed"; return 1; }
  number=$(printf '%s' "$HEARD" | node -e '
      let text = ""; process.stdin.on("data", (c) => (text += c)).on("end", () => {
        const hit = JSON.parse(text || "[]").find((i) => i.title === process.argv[1]);
        if (hit) console.log(hit.number);
      });' "$title") || { rm -f "$body"; report_failed "$suite" "gh issue list failed"; return 1; }
  if [ -n "$number" ]; then
    limited "$GH_LIMIT" as_bot issue comment "$number" -R "$REPO" --body-file "$body" >/dev/null; rc=$?
    [ $rc -eq 0 ] && echo "nightly-parts: $suite red; commented on #$number"
  else
    hear "$GH_LIMIT" as_bot issue create -R "$REPO" --title "$title" --body-file "$body"; rc=$? url=$HEARD
    if [ $rc -eq 0 ]; then
      echo "nightly-parts: $suite red; opened $url"
      limited "$GH_LIMIT" as_bot issue edit "${url##*/}" -R "$REPO" --add-label "$LABEL" >/dev/null 2>&1 \
        || echo "nightly-parts: label not applied to $url (the bot cannot label)"
    fi
  fi
  rm -f "$body"
  [ $rc -eq 0 ] || { report_failed "$suite" "gh exited $rc"; return 1; }
}

usage() { echo "usage: nightly-parts.sh [--list <repo> | --history <repo> <sha> | --file-issue <suite> <log> <sha>]" >&2; exit 2; }
case "${1:-}" in
  --history) [ $# -eq 3 ] || usage
    cd -- "$2" || exit 1
    sh ./scripts/gate/full-history.sh . "$3"; exit ;;
  --list) [ $# -eq 2 ] || usage; parts "$2"; exit ;;
  --file-issue) [ $# -eq 4 ] || usage; file_issue "$2" "$3" "$4" || exit 3; exit ;;
  '') ;;
  *) usage ;;
esac

mkdir -p "$LOGS"
LOG=$LOGS/$(date +%F).log
exec >>"$LOG" 2>&1
echo "== nightly-parts $(date '+%F %T %Z') pid $$"

SLOT="" WT="" CID="" CIDFILE="" CLONE_PART="" STOPPED="" LOCKED="" RED=0 UNREPORTED=0
# The exit code so far: 3 once a red part went unreported, else 1 once one was red.
verdict() { [ $UNREPORTED -eq 1 ] && echo 3 || echo $RED; }
# tidy <what> <command...>: one clean-up step, under its own limit; a step that
# fails or is ended says so and stops nothing after it.
tidy() {
  local what=$1 rc
  shift
  limited "$CLEANUP_LIMIT" "$@" >/dev/null 2>&1; rc=$?
  [ $rc -eq 0 ] || echo "NIGHTLY-CLEANUP FAIL $what$([ $rc -eq 124 ] && echo " (ended at its ${CLEANUP_LIMIT}s limit)")"
}
# drop_db: the database, by the id docker gave it, which --cidfile holds even
# when docker run was ended before it answered.
drop_db() {
  [ -n "$CID" ] || CID=$(cat "$CIDFILE" 2>/dev/null)
  [ -n "$CID" ] && tidy "database $CID" command docker rm -f -v "$CID"
  [ -n "$CIDFILE" ] && rm -f "$CIDFILE"
  CID="" CIDFILE=""
}
# own_lock, own_slot: whether each still names this run. If someone took it
# away and a round holds it now, it is the round's.
own_lock() {
  local line=""
  [ -n "$LOCKED" ] && { read -r line <"$SHARED_LOCK/holder"; } 2>/dev/null
  [ "${line##* pid=}" = "$$" ]
}
own_slot() {
  local line=""
  [ -n "$SLOT" ] && { read -r line <"$SLOT/pid"; } 2>/dev/null
  [ "$line" = "$$" ]
}
drop_lock() {
  if own_lock; then rm -rf "$SHARED_LOCK"
  elif [ -n "$LOCKED" ]; then echo "nightly-parts: the shared heavy lock is no longer this run's; left alone"; fi
  LOCKED=""
}
drop_slot() {
  if own_slot; then rm -rf "$SLOT"
  elif [ -n "$SLOT" ]; then echo "nightly-parts: ${SLOT##*/} is no longer this run's; left alone"; fi
  SLOT=""
}
# The lock and the slot go first: whatever a later step does, a round can start.
cleanup() {
  local running=$RUNNING
  # A stop may land while a command's output goes to a file; this goes to the log.
  exec >>"$LOG" 2>&1
  drop_lock
  drop_slot
  [ -n "$running" ] && { end_group "$running" || echo "NIGHTLY-CLEANUP FAIL process group $running outlived KILL"; }
  drop_db
  [ -n "$CLONE_PART" ] && tidy "partial clone" rm -rf "$CLONE_PART"
  [ -n "$WT" ] && { tidy "worktree remove $WT" command git -C "$CLONE" worktree remove --force "$WT"; tidy "worktree prune" command git -C "$CLONE" worktree prune; }
  [ -n "$SCRATCH" ] && tidy "scratch $SCRATCH" rm -rf "$SCRATCH"
  echo "== nightly-parts end $(date '+%F %T %Z')"
}
trap cleanup EXIT
# Between these two a stop waits, so a lock or slot just made names its holder first.
hold_stops() { trap 'STOPPED=yes' INT TERM HUP; }
allow_stops() { trap 'exit 130' INT TERM HUP; [ -z "$STOPPED" ] || exit 130; }
allow_stops
# take_lock: the shared lock under this run's pid; 1 when someone else has it.
take_lock() {
  local rc=0
  hold_stops
  if mkdir "$SHARED_LOCK" 2>/dev/null; then
    LOCKED=yes
    echo "nightly-parts $(date -u +%FT%TZ) pid=$$" >"$SHARED_LOCK/holder" \
      || { rm -rf "$SHARED_LOCK"; LOCKED=""; echo "nightly-parts: the shared heavy lock could not be written"; exit 2; }
  else rc=1; fi
  allow_stops
  return $rc
}

# A run that cannot start is reported too, as the suite "setup".
setup_failed() {
  echo "nightly-parts: setup failed: $1"
  # The report is public: no line that names a lock's place.
  tail -80 "$LOG" | grep -v 'heavy lock' >"$SCRATCH/setup.log"
  file_issue setup "$SCRATCH/setup.log" "${SHA:-unknown}" || exit 3
  [ $UNREPORTED -eq 0 ] || exit 3
  exit 2
}
SCRATCH=$(mktemp -d "${TMPDIR:-/tmp}/nightly-parts.XXXXXX")

# The night's date and deadline, local time (BSD date on the M5, GNU elsewhere).
START=$(date +%s)
NIGHT=$(date -r "$START" +%F 2>/dev/null || date -d "@$START" +%F)
DEADLINE_AT=$(date -j -f '%Y-%m-%d %H:%M' "$NIGHT $DEADLINE" +%s 2>/dev/null || date -d "$NIGHT $DEADLINE" +%s) \
  || { echo "nightly-parts: NIGHTLY_DEADLINE '$DEADLINE' is not HH:MM"; exit 2; }

# One start a night: a second start (a retry, a wake from sleep) does nothing.
if ! mkdir "$LOGS/.started-$NIGHT" 2>/dev/null; then
  echo "nightly-parts: already started tonight ($NIGHT); this start does nothing"
  trap - EXIT; rm -rf "$SCRATCH"; exit 0
fi

load() { sysctl -n vm.loadavg 2>/dev/null | awk '{print $2}' || cut -d' ' -f1 /proc/loadavg; }
# Every lock directory to honour: the shared one, then locks.conf's lines
# (# comments, a leading ~ for HOME).
lock_dirs() {
  echo "$SHARED_LOCK"
  [ -f "$LOCKS_CONF" ] && sed -e 's/#.*//' -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//' -e "s|^~|$HOME|" "$LOCKS_CONF" | grep -v '^$'
  return 0
}
# holder_of <lock>: its holder line, and a note when the pid it names is gone.
# A dead holder is reported, never broken: the deadline covers it.
# Nor is a holder read in a folder macOS guards: opening it could block.
holder_of() {
  local line pid
  guarded "$1" && { echo 'a holder not read (its folder is guarded by macOS)'; return; }
  line=$(head -1 "$1/holder" 2>/dev/null) || line=""
  [ -n "$line" ] || { echo 'an unnamed holder'; return; }
  pid=$(printf '%s' "$line" | sed -n 's/.*pid=\([0-9][0-9]*\).*/\1/p')
  if [ -n "$pid" ] && ! kill -0 "$pid" 2>/dev/null; then echo "$line (pid $pid is not running)"; else echo "$line"; fi
}
# busy: why the M5 is not free, or nothing when it is.
busy() {
  local d l
  while read -r d; do
    [ "$d" = "$SHARED_LOCK" ] && own_lock && continue
    [ -e "$d" ] && { echo "heavy lock $d held by $(holder_of "$d")"; return; }
  done < <(lock_dirs)
  l=$(load)
  awk -v l="$l" -v cap="$ADMIT_LOAD" 'BEGIN { exit !(l + 0 >= cap + 0) }' \
    && echo "1-minute load $l (a part starts only under $ADMIT_LOAD)"
}
# gate <what> [before-deadline]: wait, never skip, until the M5 is free and this
# run holds the shared lock; it returns no other way, so nothing after it runs
# without the lock. While it waits, for whatever reason, it lets go of the lock:
# two sides never wait for each other. At the deadline, defer the rest of the
# night, report the red parts of the suite it was in, and exit with what is
# known so far. With the second word the step starts only before the deadline,
# on a free M5 too; and once the night has begun, a lock it no longer has is
# taken again only before the deadline.
gate() {
  local why said=""
  while :; do
    why=$(busy)
    if [ -z "$why" ] && [ "$(date +%s)" -ge "$DEADLINE_AT" ]; then
      if [ -n "${2:-}" ] || { [ -n "$SLOT" ] && ! own_lock; }; then why="the deadline has passed"; fi
    fi
    if [ -z "$why" ]; then
      own_lock && return 0
      # Taken: look once more, since another lock may have gone up meanwhile.
      take_lock && continue
      why="heavy lock $SHARED_LOCK was taken first"
    fi
    drop_lock
    if [ "$(date +%s)" -ge "$DEADLINE_AT" ]; then
      echo "NIGHTLY-PARTS DEFERRED before $1 at the $DEADLINE deadline: $why${SHA:+ sha=$SHA}"
      [ -z "${RED_PARTS:-}" ] || file_issue "$suite" "$out" "$SHA" || UNREPORTED=1
      exit "$(verdict)"
    fi
    [ "$why" = "$said" ] || { echo "nightly-parts: waiting before $1: $why"; said=$why; }
    sleep 60
  done
}

IN_GUARDED=""
for place in "clone=$CLONE" "checkouts=$CHECKOUTS"; do
  guarded "${place#*=}" || continue
  echo "nightly-parts: GUARDED FOLDER ${place#*=}"
  IN_GUARDED="${IN_GUARDED:+$IN_GUARDED, }${place%%=*}"
done
[ -z "$IN_GUARDED" ] || setup_failed "in a folder macOS guards: $IN_GUARDED; a privacy prompt there would block the night"

# The shared lock, then a gate slot (the slot code of the round's m5-gate.sh).
mkdir -p "$SLOTS" "$HEAVY"
while :; do
  gate "the night"
  hold_stops
  for i in $(seq 1 $MAX_SLOTS); do
    s=$SLOTS/slot-$i
    # A slot whose holder is gone is free again: removed only under its reclaim lock, holder re-read there (S2324-1).
    if [ -d "$s" ] && ! kill -0 "$(cat "$s/pid" 2>/dev/null || echo 0)" 2>/dev/null && mkdir "$s.reclaim" 2>/dev/null; then kill -0 "$(cat "$s/pid" 2>/dev/null || echo 0)" 2>/dev/null || rm -rf "$s"; rmdir "$s.reclaim"; fi
    if mkdir "$s" 2>/dev/null; then echo $$ >"$s/pid"; SLOT=$s; break 2; fi
  done
  allow_stops
  drop_lock
  [ "$(date +%s)" -lt "$DEADLINE_AT" ] || { echo "NIGHTLY-PARTS DEFERRED before the night at the $DEADLINE deadline: every gate slot is taken"; exit 0; }
  echo "nightly-parts: every gate slot is taken; waiting"
  sleep 60
done
allow_stops
echo "nightly-parts: slot ${SLOT##*/}, load $(load), shared heavy lock $SHARED_LOCK"

# Made only when it is missing: main alone, its whole history, no files checked
# out. It is moved into place whole, so a clone that was cut off is never used.
if [ ! -d "$CLONE" ]; then
  echo "nightly-parts: no clone yet; making it"
  mkdir -p "$(dirname "$CLONE")"
  CLONE_PART=$CLONE.part-$$
  git clone -q --no-checkout --single-branch --branch main "https://github.com/$REPO.git" "$CLONE_PART" \
    && mv "$CLONE_PART" "$CLONE" || setup_failed "no clone, and it could not be made"
  CLONE_PART=""
fi
git -C "$CLONE" fetch -q origin main || setup_failed "fetch of origin/main"
hear "$STEP_LIMIT" command git -C "$CLONE" rev-parse origin/main || setup_failed "no origin/main"
SHA=$HEARD
mkdir -p "$CHECKOUTS"
WT=$CHECKOUTS/nightly-parts-$(date +%Y%m%d-%H%M%S)
git -C "$CLONE" worktree add -q --detach "$WT" "$SHA" || setup_failed "worktree at $SHA"
cd "$WT" || setup_failed "cd $WT"
echo "nightly-parts: main $SHA"
limited "$STEP_LIMIT" nice -n 15 pnpm install --frozen-lockfile --prefer-offline >"$SCRATCH/install.log" 2>&1 \
  || { tail -40 "$SCRATCH/install.log"; setup_failed "pnpm install"; }
hear "$STEP_LIMIT" parts "$WT" counts || setup_failed "the shard plan"
SUITES=$HEARD

# docker_ready: whether Docker starts a plain container and one that mounts the
# checkout, each under docker-ready.mjs's own short limit; what is wrong is logged.
docker_ready() { limited "$STEP_LIMIT" node "$WT/scripts/ops/docker-ready.mjs" "$WT"; }
# docker_stopped_it <exit code> <log>: whether a part has no verdict because Docker
# starts nothing: cut off at its limit, no failed assertion named, Docker frozen or
# refusing. A part the runner judged is red, whatever Docker does afterwards.
# Asked before the clean-up, which a frozen Docker would hold to its limit.
docker_stopped_it() {
  local rc
  [ "$1" -eq 124 ] || return 1
  grep -q '^db-conformance: failed assertion in ' "$2" && return 1
  docker_ready; rc=$?
  [ $rc -eq 75 ] || [ $rc -eq 69 ]
}
# The suite's red parts so far, reported before the night stops inside it.
report_red_so_far() { [ -z "$RED_PARTS" ] || file_issue "$suite" "$out" "$SHA" || UNREPORTED=1; }
# Looked at first, so a frozen Docker is reported now and not after the scan,
# which needs no container and still runs.
DOCKER_REPORTED=""
if ! docker_ready; then
  echo "nightly-parts: Docker starts no container; the history scan runs, the parts wait for it"
  tail -20 "$LOG" | grep -v 'heavy lock' >"$SCRATCH/docker.log"
  file_issue setup "$SCRATCH/docker.log" "$SHA" || UNREPORTED=1
  DOCKER_REPORTED=yes
fi

# fresh_db: a throwaway Postgres on a random local port; its password is masked out of the log.
fresh_db() {
  local ready=no port t0
  PW=$(LC_ALL=C od -An -tx1 -N12 /dev/urandom | tr -d ' \n')
  CIDFILE=$SCRATCH/cid
  hear "$STEP_LIMIT" node "$WT/scripts/ops/docker-ready.mjs" --start run -d --cidfile "$CIDFILE" --label oa-nightly-parts=1 -p 127.0.0.1::5432 \
    -e POSTGRES_PASSWORD="$PW" -e POSTGRES_DB=conformance "$PG_IMAGE" || return 1
  CID=$HEARD
  t0=$(date +%s)
  while [ $(( $(date +%s) - t0 )) -lt $PG_WAIT ]; do
    limited $PG_TRY command docker exec "$CID" pg_isready -q -h 127.0.0.1 -U postgres -d conformance 2>/dev/null && { ready=yes; break; }
    sleep 1
  done
  [ $ready = yes ] || { echo "nightly-parts: Postgres did not answer within ${PG_WAIT}s"; return 1; }
  hear "$STEP_LIMIT" command docker port "$CID" 5432/tcp || return 1
  port=$(printf '%s\n' "$HEARD" | head -1 | sed 's/.*://')
  export DATABASE_URL="postgres://postgres:$PW@127.0.0.1:$port/conformance"
  export FIXTURE_PG_CONTAINER=$CID
}

# part_name <i/k>: HEARD is the one run item --shard i/k holds for the suite's
# manifest. With k items in k shards each shard holds exactly one
# (scripts/db-shards.ts assignShards); --list exits 3 and needs no database.
part_name() {
  DATABASE_URL=postgres://list.invalid/none hear "$STEP_LIMIT" node scripts/db-conformance.mjs \
    --manifest "$SCRATCH/manifest.json" --shard "$1" --list 2>/dev/null
  [ $? -ne 124 ] && [ "$(printf '%s\n' "$HEARD" | grep -c .)" -eq 1 ]
}

# run_part <i/k> <name> <log>: one part, under PART_LIMIT seconds (124 past it);
# masked output to <log> and the night's log.
part_output() {
  nice -n 15 node scripts/db-conformance.mjs --manifest "$SCRATCH/manifest.json" --shard "$1" 2>&1 \
    | sed -u "s/$PW/[masked]/g" | tee "$2"
}
run_part() {
  local rc
  limited "$PART_LIMIT" part_output "$1" "$3"; rc=$?
  [ $rc -ne 124 ] || echo "nightly-parts: $2 over the ${PART_LIMIT}s part limit" | tee -a "$3"
  return $rc
}

# Keep the detailed scan log local. Paths or commit metadata rejected by a
# content scanner must not be copied into a public issue body.
history_log=$LOGS/$(date +%F)-history.log
: >"$history_log"
# suite, out and RED_PARTS are what gate reports when it defers mid-scan.
suite=history out=$SCRATCH/history-summary.log RED_PARTS=""
: >"$out"
for step in content secrets; do
  gate "the history scan ($step)" before-deadline
  t0=$(date +%s)
  limited "$SCAN_LIMIT" nice -n 15 sh scripts/gate/full-history.sh "$WT" "$SHA" "$step" >>"$history_log" 2>&1; rc=$?
  took=$(( $(date +%s) - t0 ))
  if [ $rc -eq 0 ]; then
    echo "nightly-parts: history scan step $step clean seconds=$took"
  elif [ $rc -eq 124 ]; then
    RED=1 RED_PARTS="${RED_PARTS:+$RED_PARTS, }$step (over the ${SCAN_LIMIT}s limit)"
    echo "NIGHTLY-HISTORY FAIL $step seconds=$took over the ${SCAN_LIMIT}s scan limit sha=$SHA log=$history_log"
    echo "The history scan step '$step' did not finish inside its ${SCAN_LIMIT}s limit and was ended. That is no finding, and no pass either: this night did not check that part of the history." >>"$out"
  else
    RED=1 RED_PARTS="${RED_PARTS:+$RED_PARTS, }$step"
    echo "NIGHTLY-HISTORY FAIL $step seconds=$took exit=$rc sha=$SHA log=$history_log"
    echo "The whole-history content scan failed (step '$step'). Inspect the private history log on the runner." >>"$out"
  fi
done
if [ -z "$RED_PARTS" ]; then
  echo "NIGHTLY-HISTORY PASS sha=$SHA"
else
  file_issue history "$out" "$SHA" || UNREPORTED=1
fi
if [ -n "$DOCKER_REPORTED" ] && ! docker_ready; then
  echo "nightly-parts: Docker still starts no container; no part ran"
  [ $UNREPORTED -eq 0 ] || exit 3
  exit 2
fi
# Each part of each suite on its own: its own gate, Postgres and limit. A red
# suite files one report, after its last part, naming every red part.
while read -r suite count; do
  out=$SCRATCH/$(basename "$suite").log
  : >"$out"
  printf '{"conformance":["%s"]}\n' "$suite" >"$SCRATCH/manifest.json"
  RED_PARTS=""
  for i in $(seq 1 "$count"); do
    if part_name "$i/$count"; then name=$HEARD; else name="$suite#$i/$count"; fi
    gate "$name"
    if ! fresh_db; then
      echo "nightly-parts: no Postgres for $name"
      report_red_so_far
      setup_failed "a Postgres for $name"
    fi
    t0=$(date +%s)
    run_part "$i/$count" "$name" "$SCRATCH/part.log"; rc=$?
    if docker_stopped_it $rc "$SCRATCH/part.log"; then
      echo "NIGHTLY-PART NOT COUNTED $name seconds=$(( $(date +%s) - t0 )) exit=$rc sha=$SHA: Docker stopped starting containers"
      report_red_so_far
      setup_failed "Docker stopped starting containers during $name, which counts as neither red nor passed"
    fi
    drop_db
    cat "$SCRATCH/part.log" >>"$out"
    if [ $rc -eq 0 ]; then
      echo "NIGHTLY-PART PASS $name seconds=$(( $(date +%s) - t0 )) sha=$SHA"
    else
      RED=1
      RED_PARTS="${RED_PARTS:+$RED_PARTS, }${name##*#}$([ $rc -eq 124 ] && echo " (over the ${PART_LIMIT}s limit)")"
      echo "NIGHTLY-PART FAIL $name seconds=$(( $(date +%s) - t0 )) exit=$rc sha=$SHA"
    fi
  done
  if [ -n "$RED_PARTS" ]; then
    file_issue "$suite" "$out" "$SHA" || UNREPORTED=1
  fi
done <<<"$SUITES"

echo "NIGHTLY-PARTS $([ $RED -eq 0 ] && echo PASS || echo FAIL) sha=$SHA$([ $UNREPORTED -eq 1 ] && echo ' report=failed')"
exit "$(verdict)"
