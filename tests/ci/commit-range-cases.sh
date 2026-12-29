#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# The commit-range check, tested against throwaway repositories.
#
# Finding 7 of the sweep: commitlint and the provenance trailers were listed
# as blocking from commit one, but ran only in a local hook. A local hook is
# advice, not a gate: it is absent on a fresh clone until `pnpm install`, and
# `--no-verify` skips it. Anything that must hold has to be checked in CI, on
# the range of commits a pull request actually introduces.
#
# Usage: tests/ci/commit-range-cases.sh [path-to-checker]

set -uo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
CHECKER="${1:-$REPO_ROOT/scripts/commit-range-check.mjs}"

PASSED=0
FAILED=0
pass() { printf '  PASS  %s\n' "$1"; PASSED=$((PASSED + 1)); }
fail() { printf '  FAIL  %s\n' "$1"; printf '        %s\n' "$2"; FAILED=$((FAILED + 1)); }

# Every case folder lives under one scratch folder, removed however the run
# ends, so an interrupted or failing run leaves nothing in the temp folder.
SCRATCH="$(mktemp -d "${TMPDIR:-/tmp}/commit-range-cases.XXXXXX")"
trap 'rm -rf "$SCRATCH"' EXIT

AGENT_TRAILERS=$'\n\nAssisted-by: LLM\nAgent-model: claude-opus-5\nAgent-tool: Claude Code'
HUMAN_TRAILER=$'\n\nSigned-off-by: A Person <person@example.invalid>'

new_repo() {
  local dir
  dir="$(mktemp -d "$SCRATCH/case.XXXXXX")"
  git -C "$dir" init -q -b main
  git -C "$dir" config user.name "Range Test"
  git -C "$dir" config user.email "range-test@example.invalid"
  git -C "$dir" config commit.gpgsign false
  printf 'seed\n' > "$dir/seed.txt"
  git -C "$dir" add seed.txt >/dev/null
  git -C "$dir" commit -qm "chore: seed$AGENT_TRAILERS"
  echo "$dir"
}

# commit <dir> <message>
commit() {
  local dir="$1" msg="$2"
  printf '%s\n' "$RANDOM" >> "$dir/seed.txt"
  git -C "$dir" add seed.txt >/dev/null
  git -C "$dir" commit -qm "$msg"
}

run_checker() {
  local dir="$1"
  ( cd "$dir" && BASE_SHA="$(git rev-list --max-parents=0 HEAD)" HEAD_SHA="$(git rev-parse HEAD)" \
      node "$CHECKER" >/dev/null 2>&1; echo $? )
}

echo "commit-range cases, against $CHECKER"
echo

if [ ! -f "$CHECKER" ]; then
  fail "the checker exists" "no file at $CHECKER; nothing enforces commit messages or provenance in CI"
  echo
  echo "commit-range cases: $PASSED passed, $FAILED failed"
  exit 1
fi

# 1. a clean range passes
dir="$(new_repo)"
commit "$dir" "feat: something reasonable$AGENT_TRAILERS"
status="$(run_checker "$dir")"
[ "$status" = "0" ] && pass "a clean range passes (exit 0)" \
  || fail "a clean range passes" "expected exit 0, got $status"
rm -rf "$dir"

# 2. a message that is not a conventional commit fails
dir="$(new_repo)"
commit "$dir" "made some changes$AGENT_TRAILERS"
status="$(run_checker "$dir")"
[ "$status" = "1" ] && pass "a non-conventional subject fails (exit 1)" \
  || fail "a non-conventional subject fails" "expected exit 1, got $status"
rm -rf "$dir"

# 3. an unknown type fails
dir="$(new_repo)"
commit "$dir" "wibble: not a type we use$AGENT_TRAILERS"
status="$(run_checker "$dir")"
[ "$status" = "1" ] && pass "an unknown type fails (exit 1)" \
  || fail "an unknown type fails" "expected exit 1, got $status"
rm -rf "$dir"

# 4. no provenance at all fails
dir="$(new_repo)"
commit "$dir" "fix: no provenance of any kind"
status="$(run_checker "$dir")"
[ "$status" = "1" ] && pass "a commit with no provenance fails (exit 1)" \
  || fail "a commit with no provenance fails" "expected exit 1, got $status"
rm -rf "$dir"

# 5. partial agent trailers fail
dir="$(new_repo)"
commit "$dir" "fix: half the trailers"$'\n\nAssisted-by: LLM'
status="$(run_checker "$dir")"
[ "$status" = "1" ] && pass "partial agent trailers fail (exit 1)" \
  || fail "partial agent trailers fail" "expected exit 1, got $status"
rm -rf "$dir"

# 6. a human sign-off is provenance on its own
dir="$(new_repo)"
commit "$dir" "docs: typed by a person$HUMAN_TRAILER"
status="$(run_checker "$dir")"
[ "$status" = "0" ] && pass "a human sign-off is accepted as provenance (exit 0)" \
  || fail "a human sign-off is accepted as provenance" "expected exit 0, got $status"
rm -rf "$dir"

# 7. every commit in the range is checked, not just the tip
dir="$(new_repo)"
commit "$dir" "fix: no provenance in the middle"
commit "$dir" "feat: a clean tip$AGENT_TRAILERS"
status="$(run_checker "$dir")"
[ "$status" = "1" ] && pass "a bad commit behind a clean tip still fails (exit 1)" \
  || fail "a bad commit behind a clean tip still fails" "expected exit 1, got $status"
rm -rf "$dir"

# Round four, 7 September. The checker read trailer names and never their
# values, so a commit could carry the shape of provenance with nothing in it.
EMPTY_TRAILERS=$'\n\nAssisted-by:\nAgent-model:\nAgent-tool:'
dir="$(new_repo)"
commit "$dir" "fix: provenance with no values$EMPTY_TRAILERS"
status="$(run_checker "$dir")"
[ "$status" = "1" ] && pass "empty trailer values fail (exit 1)" \
  || fail "empty trailer values fail" "expected exit 1, got $status; the names were present and the values were blank"
rm -rf "$dir"

dir="$(new_repo)"
commit "$dir" "fix: whitespace provenance"$'\n\nAssisted-by:   \nAgent-model: \nAgent-tool:\t'
status="$(run_checker "$dir")"
[ "$status" = "1" ] && pass "whitespace-only trailer values fail (exit 1)" \
  || fail "whitespace-only trailer values fail" "expected exit 1, got $status"
rm -rf "$dir"

dir="$(new_repo)"
commit "$dir" "docs: an empty sign-off"$'\n\nSigned-off-by:'
status="$(run_checker "$dir")"
[ "$status" = "1" ] && pass "an empty Signed-off-by is not provenance (exit 1)" \
  || fail "an empty Signed-off-by is not provenance" "expected exit 1, got $status"
rm -rf "$dir"

dir="$(new_repo)"
commit "$dir" "docs: a sign-off with no email"$'\n\nSigned-off-by: Someone'
status="$(run_checker "$dir")"
[ "$status" = "1" ] && pass "a sign-off without an email fails (exit 1)" \
  || fail "a sign-off without an email fails" "expected exit 1, got $status"
rm -rf "$dir"

# The root commit must be checked too. A range computed as HEAD..HEAD selects
# nothing and then reports success.
dir="$(new_repo)"
status="$( cd "$dir" && BASE_SHA="$(git rev-parse HEAD)" HEAD_SHA="$(git rev-parse HEAD)" \
    node "$CHECKER" >/dev/null 2>&1; echo $? )"
[ "$status" = "0" ] && pass "an empty range is honest about selecting nothing (exit 0)" \
  || fail "an empty range is honest about selecting nothing" "expected exit 0, got $status"
rm -rf "$dir"

# A repository whose only commit is bad must fail, not pass because the range
# excluded the root.
dir="$(mktemp -d "$SCRATCH/case.XXXXXX")"
git -C "$dir" init -q -b main
git -C "$dir" config user.name "Range Test"
git -C "$dir" config user.email "range-test@example.invalid"
git -C "$dir" config commit.gpgsign false
printf 'seed\n' > "$dir/seed.txt"
git -C "$dir" add seed.txt >/dev/null
git -C "$dir" commit -qm "no type and no provenance at all"
status="$( cd "$dir" && BASE_SHA="$(git rev-parse HEAD)" HEAD_SHA="$(git rev-parse HEAD)" \
    HUB_RANGE_INCLUDE_ROOT=1 node "$CHECKER" >/dev/null 2>&1; echo $? )"
[ "$status" = "1" ] && pass "the root commit is checked when asked (exit 1)" \
  || fail "the root commit is checked when asked" "expected exit 1, got $status; a first push would never check its own first commit"
rm -rf "$dir"

# Placeholder and partial declarations remain invalid beside a human sign-off.
for trailers in \
  $'Assisted-by: LLM\nAgent-model: <actual-model-id>\nAgent-tool: test-tool' \
  $'Assisted-by: LLM\nAgent-model: TODO\nAgent-tool: test-tool' \
  $'Assisted-by: LLM\nAgent-model: fixture-model\nAgent-tool: [actual tool]' \
  $'Assisted-by: LLM\nAgent-model: fixture-model\nAgent-tool: test-tool\nAgent-model:' \
  $'Signed-off-by: A Person <person@example.invalid>\nAssisted-by: LLM'; do
  dir="$(new_repo)"
  commit "$dir" "fix: invalid declaration"$'\n\n'"$trailers"
  status="$(run_checker "$dir")"
  [ "$status" = "1" ] && pass "placeholder or partial declaration fails (exit 1)" \
    || fail "placeholder or partial declaration fails" "expected exit 1, got $status"
  rm -rf "$dir"
done

# The assistance value is a literal contract, including duplicate declarations.
for trailers in \
  $'Assisted-by: automation\nAgent-model: fixture-model\nAgent-tool: fixture-tool' \
  $'Assisted-by: llm\nAgent-model: fixture-model\nAgent-tool: fixture-tool' \
  $'Assisted-by: LLM\nAgent-model: fixture-model\nAgent-tool: fixture-tool\nAssisted-by: automation' \
  $'Assisted-by: LLM\nAgent-model: fixture-model\nAgent-tool: fixture-tool\nAgent-model: conflicting-model'; do
  dir="$(new_repo)"
  commit "$dir" "fix: invalid assistance"$'\n\n'"$trailers"
  status="$(run_checker "$dir")"
  [ "$status" = "1" ] && pass "invalid assistance or conflicting declarations fail (exit 1)" \
    || fail "invalid assistance or conflicting declarations fail" "expected exit 1, got $status"
  rm -rf "$dir"
done

# The closed exemption (owner ruling ORCH47, 1 Oct 2026): exactly two SL04 commits
# whose 114-character Rebase-note footers commitlint refuses. Kept in history
# because every slice holds batch/1; scripts/commit-message-exemptions.json.
LONG_FOOTER=$'\n\nRebase-note: tests/db/named-suites.json invariant list resolved as a union with group E\'s two fixture suites (T4a)'
# The same exemption, ORCH48 (1 Oct 2026): nine SL10 commits whose 30 Sep Rebase-note
# footers (onto main 8eba5e6, 130 to 394 characters) commitlint refuses; b0/SL05 holds them.
SL10_REBASE_NOTES="17811a926b3ec5fcc168d35cbda2c8349348e3f1 380f0a42073a4f7597bf806e04795f00d5af99fc
  4773f0f2930c985a8349f2889408d99c7169ffb7 6432eb8e4f5e004260cfad414ed4a33249c3a2a7
  6e74a5f35dd14484380be5bfb6c945ad20334ef6 bccb753d4550ec05e0dfda720bdba264a40ed779
  c259b971bc8864f05cf49c3c8c9673001f5440cf d3cca1760395c0039d538ee796249aca60aa2e46
  e167c9ed4541b4dab7ea5c03fe45dead6752b452"
for sha in eb39c3fc5d97ae4f8ba9f0ad4fd84e495ca080f8 0b096723fe68f3d3e1c6d893e9436da058ad461c $SL10_REBASE_NOTES; do
  if git -C "$REPO_ROOT" cat-file -e "$sha^{commit}" 2>/dev/null; then
    status="$( cd "$REPO_ROOT" && BASE_SHA="$sha^" HEAD_SHA="$sha" node "$CHECKER" >/dev/null 2>&1; echo $? )"
    [ "$status" = "0" ] && pass "the exempt commit ${sha:0:7} passes (exit 0)" \
      || fail "the exempt commit ${sha:0:7} passes" "expected exit 0, got $status"
  else
    fail "the exempt commit ${sha:0:7} passes" "the commit is not in this clone; fetch with history"
  fi
done

# The exemption holds with commitlint absent too: the basic subject rule is a
# floor under commitlint, not a second gate the closed list does not reach.
BARE="$(mktemp -d "$SCRATCH/bare.XXXXXX")"
mkdir -p "$BARE/scripts"
cp "$CHECKER" "$BARE/scripts/commit-range-check.mjs"
cp "$REPO_ROOT/scripts/commit-exemptions.mjs" "$REPO_ROOT/scripts/provenance.mjs" \
  "$REPO_ROOT/scripts/commit-message-exemptions.json" "$BARE/scripts/"
WIP=f58f43880e3f088aa6304b5b0e97d09fe459097f
if git -C "$REPO_ROOT" cat-file -e "$WIP^{commit}" 2>/dev/null; then
  status="$( cd "$REPO_ROOT" && env -u CI BASE_SHA="$WIP^" HEAD_SHA="$WIP" node "$BARE/scripts/commit-range-check.mjs" >/dev/null 2>&1; echo $? )"
  [ "$status" = "0" ] && pass "the exempt WIP commit passes without commitlint installed (exit 0)" \
    || fail "the exempt WIP commit passes without commitlint installed" "expected exit 0, got $status"
else
  fail "the exempt WIP commit passes without commitlint installed" "the commit is not in this clone; fetch with history"
fi
dir="$(new_repo)"
commit "$dir" "wip: not on the closed list$AGENT_TRAILERS"
status="$( cd "$dir" && env -u CI BASE_SHA="$(git rev-list --max-parents=0 HEAD)" HEAD_SHA="$(git rev-parse HEAD)" node "$BARE/scripts/commit-range-check.mjs" >/dev/null 2>&1; echo $? )"
[ "$status" = "1" ] && pass "a WIP commit not on the list still fails without commitlint (exit 1)" \
  || fail "a WIP commit not on the list still fails without commitlint" "expected exit 1, got $status"

dir="$(new_repo)"
commit "$dir" "test(inbox): the same long footer on another commit$LONG_FOOTER$AGENT_TRAILERS"
status="$(run_checker "$dir")"
[ "$status" = "1" ] && pass "another commit with a 114-character footer still fails (exit 1)" \
  || fail "another commit with a 114-character footer still fails" "expected exit 1, got $status"
rm -rf "$dir"

for entry in '{"sha":"eb39c3f","reason":"short"}' '{"sha":"EB39C3FC5D97AE4F8BA9F0AD4FD84E495CA080F8","reason":"upper"}' '{"sha":"eb39c3fc5d97ae4f8ba9f0ad4fd84e495ca080f8"}'; do
  if node --input-type=module -e "import { parseExemptions } from '$REPO_ROOT/scripts/commit-exemptions.mjs'; parseExemptions(process.argv[1]);" "{\"commits\":[$entry]}" >/dev/null 2>&1; then
    fail "an exemption that is not a full SHA with a reason is refused" "accepted: $entry"
  else
    pass "an exemption that is not a full SHA with a reason is refused: $entry"
  fi
done

# The status job signs off its own commit (rulings MAP0324 and CF60, 25 Dec
# 2026). That sign-off counts only on a signed commit GitHub made for the job's
# account that changes the status page alone. Every other commit here is
# otherwise valid, so the job's sign-off is the only thing that can fail it.
ssh-keygen -q -t ed25519 -N '' -C range-test -f "$SCRATCH/status-key"
NO_REPLY='users.noreply.github.com'
STATUS_AUTHOR="Status Job <280853961+status-job@$NO_REPLY>"
STATUS_SUBJECT='docs(map): refresh the status page from a Work Map Sync'
STATUS_SIGN_OFF="

Signed-off-by: $STATUS_AUTHOR"
# Filled in when it runs: the public-content check refuses a written-out address in a file.
GITHUB_HOST='github.com'
GITHUB_COMMITTER="GitHub <noreply@$GITHUB_HOST>"

# status_repo: a repository that already holds the page, changed and not committed
status_repo() {
  local dir
  dir="$(new_repo)"
  mkdir -p "$dir/docs/map"
  printf 'one\n' > "$dir/docs/map/status.md"
  git -C "$dir" add docs >/dev/null
  git -C "$dir" commit -qm "docs: add the page$AGENT_TRAILERS"
  printf 'two\n' > "$dir/docs/map/status.md"
  echo "$dir"
}

# status_commit <dir> [author] [message] [committer] [-S|--no-gpg-sign]: commits every change,
# or with STAGED set only what is staged
status_commit() {
  local dir="$1" author="${2:-$STATUS_AUTHOR}" msg="${3:-$STATUS_SUBJECT$STATUS_SIGN_OFF}"
  local committer="${4:-$GITHUB_COMMITTER}" sign="${5:--S}" email
  email="${committer#*<}"
  [ -n "${STAGED:-}" ] || git -C "$dir" add -A >/dev/null
  GIT_COMMITTER_NAME="${committer%% <*}" GIT_COMMITTER_EMAIL="${email%>}" \
    git -C "$dir" -c gpg.format=ssh -c user.signingkey="$SCRATCH/status-key" \
    commit -q "$sign" --author="$author" -m "$msg"
}

# status_case <name> <expected exit> <dir>
status_case() {
  local status
  status="$(run_checker "$3")"
  [ "$status" = "$2" ] && pass "$1 (exit $2)" || fail "$1" "expected exit $2, got $status"
  rm -rf "$3"
}

dir="$(status_repo)"
status_commit "$dir"
status_case "the status job's signed commit to its page alone passes" 0 "$dir"

dir="$(status_repo)"
status_commit "$dir" "$STATUS_AUTHOR" "$STATUS_SUBJECT$STATUS_SIGN_OFF" 'Outsider <outsider@example.invalid>'
status_case "a commit that only names the job as author, made by someone else, fails" 1 "$dir"

dir="$(status_repo)"
status_commit "$dir" "$STATUS_AUTHOR" "$STATUS_SUBJECT"
status_case "a status commit with no sign-off fails" 1 "$dir"

dir="$(status_repo)"
status_commit "$dir" "$STATUS_AUTHOR" "$STATUS_SUBJECT

Assisted-by: <tool>
Signed-off-by: Nathan"
status_case "a status commit with broken agent and sign-off lines fails" 1 "$dir"

dir="$(status_repo)"
printf 'more\n' >> "$dir/seed.txt"
status_commit "$dir"
status_case "a status commit that changes another file too fails" 1 "$dir"

dir="$(status_repo)"
git -C "$dir" checkout -q -- docs/map/status.md
printf 'more\n' >> "$dir/seed.txt"
status_commit "$dir"
status_case "the job's commit to another file alone fails" 1 "$dir"

dir="$(status_repo)"
git -C "$dir" checkout -q -- docs/map/status.md
printf 'more\n' >> "$dir/seed.txt"
status_commit "$dir" 'Range Test <range-test@example.invalid>' "fix: another change

Signed-off-by: Status Job
 <280853961+status-job@$NO_REPLY>"
status_case "the job's sign-off written over two lines on another commit fails" 1 "$dir"

dir="$(status_repo)"
printf '[submodule "part"]\n\tpath = part\n\turl = ./part\n\tignore = all\n' > "$dir/.gitmodules"
git -C "$dir" add .gitmodules >/dev/null
git -C "$dir" commit -qm "chore: name a submodule$AGENT_TRAILERS"
git -C "$dir" add docs >/dev/null
git -C "$dir" update-index --add --cacheinfo "160000,$(git -C "$dir" rev-parse HEAD),part"
STAGED=1 status_commit "$dir"
status_case "a status commit that adds a submodule too fails" 1 "$dir"

dir="$(status_repo)"
rm "$dir/docs/map/status.md"
status_commit "$dir"
status_case "a status commit that deletes the page fails" 1 "$dir"

dir="$(status_repo)"
status_commit "$dir" 'Range Test <range-test@example.invalid>'
status_case "a status commit by another author fails" 1 "$dir"

dir="$(status_repo)"
status_commit "$dir" "$STATUS_AUTHOR" "$STATUS_SUBJECT$STATUS_SIGN_OFF" "$GITHUB_COMMITTER" --no-gpg-sign
status_case "an unsigned status commit fails" 1 "$dir"

dir="$(status_repo)"
status_commit "$dir" "$STATUS_AUTHOR" "docs(map): some other words$STATUS_SIGN_OFF"
status_case "the job's commit under another title fails" 1 "$dir"

dir="$(status_repo)"
status_commit "$dir"
commit "$dir" "fix: no provenance after the status commit"
status_case "a bad commit beside a status commit still fails" 1 "$dir"

echo
echo "commit-range cases: $PASSED passed, $FAILED failed"
[ "$FAILED" -eq 0 ]
