#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# Review evidence, bound to a revision.
#
# ADR 0046: Nathan merges only what the machine has already proven, and the
# required checks include a code-review evidence check and a security-review
# check. Round four found neither in CI, so a pull request could carry a
# review of one revision and merge another, or carry no review at all.
#
# The rule this enforces: the pull request body must carry a review
# checkpoint block whose head is the head being merged. Evidence for a
# different revision is not evidence for this one.
#
# Usage: tests/ci/review-evidence-cases.sh [path-to-script]

set -uo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
CHECKER="${1:-$REPO_ROOT/scripts/review-evidence-check.mjs}"

PASSED=0
FAILED=0
pass() { printf '  PASS  %s\n' "$1"; PASSED=$((PASSED + 1)); }
fail() { printf '  FAIL  %s\n' "$1"; printf '        %s\n' "$2"; FAILED=$((FAILED + 1)); }

HEAD=1111111111111111111111111111111111111111
OTHER=2222222222222222222222222222222222222222

# CQ-13, product issue 42: each case starts with a good record unless it sets RECORD.
RECORD="Reviewer: Sol (Codex)
Model: gpt-6-sol
Head SHA: @HEAD@
Verdict: approve

"
BUILDER=claude-opus-5-5
# The range's commits, `<sha> <subject>` per line; none unless a case sets COMMITS.
COMMITS=""
# The pull request's labels, newline separated; none unless a case sets LABELS.
LABELS=""
DEFER_EPOCH=""
DEFER_BASE=""
EXPECT_TEXT=""
# The checker's clock, so a case reads the same on any day: before the legacy deferral's cutoff.
CLOCK='data:text/javascript,Date.now=()=>Date.parse("2026-10-14T00:00:00Z")'
unset OPS_INTERNAL_STAGE1_REVIEW_DEFERRAL

# run <label> <expect> <body> <changed files, newline separated>
run_case() {
  local label="$1" expect="$2" body="$3" files="$4" actual output
  output="$(
    PR_BODY="${RECORD//@HEAD@/$HEAD}$body" PR_LABELS="$LABELS" HEAD_SHA="$HEAD" CHANGED_FILES="$files" AGENT_MODELS="$BUILDER" RANGE_COMMITS="$COMMITS" \
      OPS_INTERNAL_STAGE1_REVIEW_DEFERRAL="$DEFER_EPOCH" BASE_SHA="$DEFER_BASE" \
      node --import "$CLOCK" "$CHECKER" 2>&1
  )"
  actual=$?
  if [ "$actual" = "$expect" ] && { [ -z "$EXPECT_TEXT" ] || [[ "$output" == *"$EXPECT_TEXT"* ]]; }; then
    pass "$label"
  else
    fail "$label" "expected exit $expect and '$EXPECT_TEXT', got $actual: $output"
  fi
}

echo "review evidence cases, against $CHECKER"
echo

if [ ! -f "$CHECKER" ]; then
  fail "the checker exists" "no file at $CHECKER; nothing binds a review to a revision in CI"
  echo; echo "review evidence cases: $PASSED passed, $FAILED failed"; exit 1
fi

if [ "${DOMAIN_FIRST_ONLY:-0}" != 1 ]; then
BARE_BLOCK="Review checkpoint
  branch:      work
  base:        main
  head:        $HEAD
  commits:     1"

GOOD_BLOCK="Review checkpoint
  branch:      work
  base:        main
  head:        $HEAD
  commits:     1

Code review: no findings"

# The template asks for both outcome lines to be replaced, whatever the change
# touches. A change on no sensitive path answers the security line with the
# fixed text; deleting the line is not an answer (Copilot on PR A, C10).
NOT_SENSITIVE="

Security review: not required: no sensitive paths changed"

run_case "a checkpoint for this head passes" 0 "$GOOD_BLOCK$NOT_SENSITIVE" "README.md"
run_case "no body at all fails" 1 "" "README.md"
run_case "a body with no checkpoint fails" 1 "I reviewed it, it is fine." "README.md"
run_case "a checkpoint for another revision fails" 1 "Review checkpoint
  head:        $OTHER" "README.md"
run_case "a checkpoint with no head fails" 1 "Review checkpoint
  branch: work" "README.md"

# The sensitive surface. ADR 0046 names auth, tenancy, tool execution,
# egress, custody and the audit chain; a change touching one needs the
# security review attached, bound to the same head.
SEC_BLOCK="$GOOD_BLOCK

Security review: run against $HEAD, no findings."

run_case "a sensitive change without a security review fails" 1 "$GOOD_BLOCK" "packages/core-custody/broker.ts"
run_case "a sensitive change with a security review passes" 0 "$SEC_BLOCK" "packages/core-custody/broker.ts"
run_case "a security review for another revision fails" 1 "$GOOD_BLOCK

Security review: run against $OTHER, no findings." "packages/core-custody/broker.ts"
run_case "the gate itself is a sensitive surface" 1 "$GOOD_BLOCK" "scripts/gate/sweep.py"
run_case "a workflow change is a sensitive surface" 1 "$GOOD_BLOCK" ".github/workflows/ci.yml"
run_case "an ordinary docs change needs no security review, only the fixed line" 0 "$GOOD_BLOCK$NOT_SENSITIVE" "docs/plan/README.md"

# Sign-in, permissions and tenancy live in directories of those names, and a
# file inside one is as sensitive as a file named after it.
for boundary in apps/api/auth/session.ts apps/api/auth/jwks.ts apps/api/auth/provider-logins.ts apps/api/Auth/session.ts \
  packages/core-records/src/tenancy/database.ts packages/core-records/src/authority/access.ts; do
  run_case "a change only to $boundary needs a security review" 1 "$GOOD_BLOCK$NOT_SENSITIVE" "$boundary"
done
run_case "a word inside a longer directory name is not the sign-in directory" 0 "$GOOD_BLOCK$NOT_SENSITIVE" "docs/authoring/README.md"

# An API-role check is replayed before every commit, and a `-- supersedes:` line
# in one switches an earlier check off (#3257): adding one needs the security
# review. An ordinary migration does not.
run_case "a new API-role check, which may supersede another, needs a security review" 1 "$GOOD_BLOCK$NOT_SENSITIVE" \
  "migrations/20261213220133_api_roles_live_receiver_policies_check.sql"
run_case "a new API-role check with a security review passes" 0 "$SEC_BLOCK" \
  "migrations/20261213220133_api_roles_live_receiver_policies_check.sql"
run_case "an ordinary migration needs no security review" 0 "$GOOD_BLOCK$NOT_SENSITIVE" \
  "migrations/20261213220134_live_receiver_role.sql"

# The real Git reader, with no CHANGED_FILES override: a path Git quotes, and a
# workflow moved out of .github/workflows/, both still touch the surface.
git_case() {
  local label="$1" expect="$2" output actual
  output="$(cd "$GIT_FIXTURE" && PR_BODY="${RECORD//@HEAD@/$GIT_HEAD}${GOOD_BLOCK//$HEAD/$GIT_HEAD}$NOT_SENSITIVE" \
    PR_LABELS="" HEAD_SHA="$GIT_HEAD" BASE_SHA="$GIT_BASE" AGENT_MODELS="$BUILDER" node "$CHECKER" 2>&1)"
  actual=$?
  if [ "$actual" = "$expect" ]; then pass "$label"; else fail "$label" "expected exit $expect, got $actual: $output"; fi
}
GIT_FIXTURE="$(mktemp -d)"
(
  cd "$GIT_FIXTURE" && git init -q && git config user.email t@example.invalid && git config user.name t &&
    git config commit.gpgsign false && mkdir -p .github/workflows scripts && echo 'on: push' > .github/workflows/ci.yml &&
    echo one > README.md && git add -A && git commit -qm base
) || fail "the Git fixture builds" "git failed in $GIT_FIXTURE"
GIT_BASE="$(git -C "$GIT_FIXTURE" rev-parse HEAD)"
echo 'x' > "$GIT_FIXTURE/scripts/caf"$'\xc3\xa9'".mjs"
git -C "$GIT_FIXTURE" add -A && git -C "$GIT_FIXTURE" commit -qm quoted
GIT_HEAD="$(git -C "$GIT_FIXTURE" rev-parse HEAD)"
git_case "a gate script whose name Git quotes needs a security review" 1
git -C "$GIT_FIXTURE" reset -q --hard "$GIT_BASE"
mkdir -p "$GIT_FIXTURE/docs" && git -C "$GIT_FIXTURE" mv .github/workflows/ci.yml docs/ci.yml
git -C "$GIT_FIXTURE" commit -qm moved
GIT_HEAD="$(git -C "$GIT_FIXTURE" rev-parse HEAD)"
git_case "a workflow moved out of .github/workflows needs a security review" 1
echo two > "$GIT_FIXTURE/README.md" && git -C "$GIT_FIXTURE" commit -qam readme
GIT_BASE="$GIT_HEAD" GIT_HEAD="$(git -C "$GIT_FIXTURE" rev-parse HEAD)"
git_case "an ordinary change read from Git needs only the fixed line" 0
rm -rf "$GIT_FIXTURE"

# Round five, 7 September. The check matched the words "security review" and
# a hash, so a body saying the review was NOT RUN, with the current hash
# beside it, passed. Matching text is not establishing that a review happened.
run_case "a security review marked NOT RUN fails" 1 "$GOOD_BLOCK

Security review: NOT RUN against $HEAD" "packages/core-custody/broker.ts"
run_case "a security review marked skipped fails" 1 "$GOOD_BLOCK

Security review: skipped for $HEAD" "packages/core-custody/broker.ts"
run_case "a security review marked pending fails" 1 "$GOOD_BLOCK

Security review: pending, $HEAD" "packages/core-custody/broker.ts"
run_case "a security review that failed fails" 1 "$GOOD_BLOCK

Security review: run against $HEAD, FAILED, two open findings." "packages/core-custody/broker.ts"
run_case "a security review with open findings fails" 1 "$GOOD_BLOCK

Security review: run against $HEAD, 2 findings open." "packages/core-custody/broker.ts"
run_case "a security review with no outcome at all fails" 1 "$GOOD_BLOCK

Security review: $HEAD" "packages/core-custody/broker.ts"
run_case "a security review with findings closed passes" 0 "$GOOD_BLOCK

Security review: run against $HEAD, 2 findings, all closed." "packages/core-custody/broker.ts"

# The same for the code review. A checkpoint block proves which revision was
# looked at; it does not say a review happened or what it concluded.
run_case "no code-review outcome fails" 1 "$BARE_BLOCK" "README.md"
run_case "a code review marked not run fails" 1 "$BARE_BLOCK

Code review: not run" "README.md"
run_case "a code review with open findings fails" 1 "$BARE_BLOCK

Code review: 3 findings open" "README.md"
run_case "one good line does not excuse a bad one" 1 "$GOOD_BLOCK

Code review: not run on the second pass" "README.md"
run_case "a code review with no findings passes" 0 "$GOOD_BLOCK

Code review: no findings$NOT_SENSITIVE" "README.md"
run_case "a code review with findings closed passes" 0 "$GOOD_BLOCK

Code review: 3 findings, all closed$NOT_SENSITIVE" "README.md"

# Round seven, 17 September. The template byte for byte, with only the
# checkpoint filled, passed: the parser read the instructional words inside
# the template's own HTML comment as an outcome. The same substring search
# failed a correct body that cited the security procedure by path.
TEMPLATE="$REPO_ROOT/.github/PULL_REQUEST_TEMPLATE.md"
if [ ! -f "$TEMPLATE" ]; then
  fail "the template exists" "no file at $TEMPLATE"
else
  # The template as shipped, with the one block an author always fills.
  FILLED_TEMPLATE="$(awk -v head="$HEAD" '
    /^```$/ { fence = fence + 1; print; if (fence == 1) { print "Review checkpoint"; print "  branch:      work"; print "  base:        main"; print "  head:        " head; print "  commits:     1" } next }
    { print }
  ' "$TEMPLATE")"

  run_case "the untouched template, checkpoint filled, fails" 1 "$FILLED_TEMPLATE" "README.md"
  run_case "the untouched template fails a sensitive change too" 1 "$FILLED_TEMPLATE" "packages/core-custody/broker.ts"

  case "$FILLED_TEMPLATE" in
    *"head:        $HEAD"*) pass "the template fixture really did carry this head" ;;
    *) fail "the template fixture really did carry this head" "the checkpoint was not inserted, so the case above proves nothing" ;;
  esac
fi

run_case "an unreplaced code-review placeholder fails" 1 "$BARE_BLOCK

Code review: REPLACE-WITH-OUTCOME" "README.md"
run_case "an unreplaced security placeholder fails" 1 "$GOOD_BLOCK

Security review: REPLACE-WITH-OUTCOME" "packages/core-custody/broker.ts"
run_case "an empty code-review field fails" 1 "$BARE_BLOCK

Code review:" "README.md"

# Citing the procedure by path is legitimate and must not read as a field.
run_case "a body citing security-review.md by path passes" 0 "$GOOD_BLOCK

Security review: run against $HEAD, no findings.
Procedure: .claude/skills/_shared/security-review.md" "packages/core-custody/broker.ts"
run_case "the procedure path alone is not a security review" 1 "$GOOD_BLOCK

See .claude/skills/_shared/security-review.md for the procedure." \
  "packages/core-custody/broker.ts"
run_case "prose mentioning a code review is not an outcome field" 1 "$BARE_BLOCK

I asked for a code review and one is coming." "README.md"
run_case "a docs change citing security-review.md still passes" 0 "$GOOD_BLOCK

The procedure lives at .claude/skills/_shared/security-review.md.$NOT_SENSITIVE" "docs/plan/README.md"

# An outcome inside an HTML comment is instruction to the author, not evidence.
run_case "an outcome hidden in an HTML comment fails" 1 "$BARE_BLOCK

Code review: <!-- no findings -->" "README.md"
run_case "a commented-out checkpoint is not a checkpoint" 1 "<!-- Review checkpoint
  head:        $HEAD -->

Code review: no findings" "README.md"

# Bullets and bold are ordinary Markdown and still read as fields.
run_case "a bulleted code-review field fails: a field counts only on a top-level plain line" 1 "$BARE_BLOCK

- **Code review**: no findings$NOT_SENSITIVE" "README.md"
run_case "a bulleted code-review field that was not run fails" 1 "$BARE_BLOCK

- **Code review**: not run" "README.md"

# Round eight, 23 September. Four holdings, each with the pair that proves it.

# 1. The outcome words were matched as bare substrings, so `not approved` read
# as an approval and a rejected review received green evidence.
run_case "a code review that is not approved fails" 1 "$BARE_BLOCK

Code review: not approved" "README.md"
run_case 'free-text "approved, no findings" is outside the grammar and fails' 1 "$BARE_BLOCK

Code review: approved, no findings" "README.md"

# 2. Only the first security-review revision was read, so a second line naming
# an older revision was invisible. Evidence for the base is not evidence here.
run_case "a second security review for an older revision fails" 1 "$GOOD_BLOCK

Security review: run against $HEAD, no findings.

Security review: run against $OTHER, no findings." "packages/core-custody/broker.ts"
run_case "two security reviews, both for this head, pass" 0 "$GOOD_BLOCK

Security review: run against $HEAD, no findings.

Security review: run against $HEAD, 1 finding, all closed." "packages/core-custody/broker.ts"

# 3. The security placeholder was read only where the surface required a
# review, so an untouched line passed on an ordinary change. The template asks
# for both lines to be replaced.
run_case "an unreplaced security placeholder fails a non-sensitive change too" 1 "$GOOD_BLOCK

Security review: REPLACE-WITH-OUTCOME" "README.md"
run_case "a non-sensitive change saying no review was called for passes" 0 "$GOOD_BLOCK

Security review: not required: no sensitive paths changed" "README.md"
# Copilot on PR A, C10: deleting the security line passed where leaving its
# placeholder failed. A missing line is not an answer on any change.
run_case "a non-sensitive change with no security line at all fails" 1 "$GOOD_BLOCK" "README.md"

# 4. The template advertises `the review found nothing` as passing wording and
# the parser refused it, so the two disagreed about a valid outcome.
run_case "the template's advertised passing wording passes" 0 "$BARE_BLOCK

Code review: the review found nothing$NOT_SENSITIVE" "README.md"
run_case "the same wording does not rescue a review still pending" 1 "$BARE_BLOCK

Code review: the review is still pending, so it found nothing to report yet" "README.md"

# Round nine, 23 September. The negation was narrower than the grammar it
# reversed, so a rejection with one word of English inside it read as green,
# and a disposition closing some of the findings read as closing all of them.

run_case "a code review that is not all closed fails" 1 "$BARE_BLOCK

Code review: not all findings are closed" "README.md"
run_case 'free-text "all findings are closed" is outside the grammar and fails' 1 "$BARE_BLOCK

Code review: all findings are closed" "README.md"

run_case "a code review that is not fully approved fails" 1 "$BARE_BLOCK

Code review: not fully approved" "README.md"
run_case 'free-text "fully approved" is outside the grammar and fails' 1 "$BARE_BLOCK

Code review: fully approved" "README.md"

run_case "a code review closing some of its findings fails" 1 "$BARE_BLOCK

Code review: 2 findings, 1 closed" "README.md"
run_case "a code review closing every finding it counted passes" 0 "$BARE_BLOCK

Code review: 2 findings, 2 closed$NOT_SENSITIVE" "README.md"

run_case "a security review closing one of three findings fails" 1 "$GOOD_BLOCK

Security review: run against $HEAD, 1 of 3 findings closed" "packages/core-custody/broker.ts"
run_case 'free-text "3 of 3 findings closed" is outside the grammar and fails' 1 "$GOOD_BLOCK

Security review: run against $HEAD, 3 of 3 findings closed" "packages/core-custody/broker.ts"

# Round ten, 24 September. Both round-nine fixes were bounded, and the bounds
# were the way through: four words between a negator and the approval, or a
# full stop between the count raised and the count closed. The inputs are the
# review's own, with this head's checkpoint and a valid sensitive security
# review beside them.
SEC_ONLY="Security review: run against $HEAD, no findings."

run_case "a negator four words from the approval fails" 1 "$BARE_BLOCK

Code review: not in any way fully approved

$SEC_ONLY" "packages/core-custody/broker.ts"
run_case "a negator in an earlier clause fails" 1 "$BARE_BLOCK

Code review: not, in any way, approved

$SEC_ONLY" "packages/core-custody/broker.ts"
run_case 'free-text "approved in every way" is outside the grammar and fails' 1 "$BARE_BLOCK

Code review: approved in every way

$SEC_ONLY" "packages/core-custody/broker.ts"

run_case "a partial closure across a full stop fails" 1 "$BARE_BLOCK

Code review: 2 findings. 1 closed

$SEC_ONLY" "packages/core-custody/broker.ts"
run_case "a partial security closure across a full stop fails" 1 "$GOOD_BLOCK

Security review: run against $HEAD, 3 findings. 1 of them closed" "packages/core-custody/broker.ts"
run_case 'free-text "2 findings. 2 closed" is outside the grammar and fails' 1 "$BARE_BLOCK

Code review: 2 findings. 2 closed

$SEC_ONLY" "packages/core-custody/broker.ts"

# Round eleven, 24 September. Counting read only `findings` and `closed`, so
# the same partial disposition in other words passed, and `approved` anywhere
# on the line approved a review that made its approval conditional.
for line in "approved with 2 findings; 1 resolved" "approved with 2 issues; 1 closed" \
  "approved with some issues"; do
  run_case "a code review line '$line' fails" 1 "$BARE_BLOCK

Code review: $line

$SEC_ONLY" "packages/core-custody/broker.ts"
  run_case "a security review line '$line' fails" 1 "$GOOD_BLOCK

Security review: run against $HEAD, $line" "packages/core-custody/broker.ts"
done
for line in "approved subject to resolving 1 finding" "approved pending the fix" \
  "approved once the blocker is fixed" "approved after the concern is addressed" \
  "approved if the problem is resolved" "approved provided the issue is closed"; do
  run_case "a conditional approval '$line' fails" 1 "$BARE_BLOCK

Code review: $line

$SEC_ONLY" "packages/core-custody/broker.ts"
done
run_case 'free-text "approved with 2 issues; 2 resolved" is outside the grammar and fails' 1 "$BARE_BLOCK

Code review: approved with 2 issues; 2 resolved

$SEC_ONLY" "packages/core-custody/broker.ts"
run_case 'free-text "2 concerns, both addressed" is outside the grammar and fails' 1 "$GOOD_BLOCK

Security review: run against $HEAD, 2 concerns, both addressed" "packages/core-custody/broker.ts"

# Round twelve, 24 September. Three rounds of phrase rules each moved the
# hole, so the outcome is no longer read as free text: the whole text after
# the field name must be one form of a closed grammar (CONTRIBUTING.md).
# Every one of these read as positive to some round of phrase rules.
for line in "changes requested; all tests passed" "can't approve; all tests passed" \
  "no findings, but changes requested" "2 findings; all addressed except one" \
  "approved; 2 findings, 2 resolved; 1 issue remains" "approved" \
  "approved with 2 findings; 2 resolved" "no findings after recheck" \
  "3 findings, 2 closed" "1 findings, all closed" "2 finding, 2 closed" "0 findings, all closed"; do
  run_case "code-review outcome '$line' is outside the grammar and fails" 1 "$BARE_BLOCK

Code review: $line

$SEC_ONLY" "packages/core-custody/broker.ts"
  run_case "security-review outcome 'run against <head>, $line' fails" 1 "$GOOD_BLOCK

Security review: run against $HEAD, $line" "packages/core-custody/broker.ts"
done
for line in "no findings" "the review found nothing" "every finding it raised is closed" \
  "1 finding, all closed" "1 finding, 1 closed" "3 findings, all closed" "3 findings, 3 closed" \
  "No findings."; do
  run_case "code-review form '$line' passes" 0 "$BARE_BLOCK

Code review: $line

$SEC_ONLY" "packages/core-custody/broker.ts"
done
for line in "no findings" "1 finding, all closed" "1 finding, 1 closed" "2 findings, all closed" \
  "2 findings, 2 closed"; do
  run_case "security-review form 'run against <head>, $line' passes" 0 "$GOOD_BLOCK

Security review: run against $HEAD, $line." "packages/core-custody/broker.ts"
done
# Round thirteen, 24 September. A free reason after `not required:` read
# anything as an answer, `pending` and a rejected review included, so the
# non-sensitive form is now one fixed text.
for line in "not required: pending" "not required: review was rejected; 2 findings, 1 closed" \
  "not required: this change touches docs only"; do
  run_case "security review '$line' fails a non-sensitive change" 1 "$GOOD_BLOCK

Security review: $line" "README.md"
done
run_case "the fixed form, any case, trailing stop, passes a non-sensitive change" 0 "$GOOD_BLOCK

Security review: Not required: No sensitive paths changed.
The diff is documentation and test fixtures only." "README.md"
run_case "the fixed form fails a sensitive change" 1 "$GOOD_BLOCK

Security review: not required: no sensitive paths changed" "packages/core-custody/broker.ts"
run_case "security review 'not required' with no reason fails" 1 "$GOOD_BLOCK

Security review: not required:" "README.md"
run_case "security review 'not required' fails a sensitive change" 1 "$GOOD_BLOCK

Security review: not required: the reviewer judged it low risk" "packages/core-custody/broker.ts"
run_case "an explanation on the following line is not read" 0 "$BARE_BLOCK

Code review: 2 findings, all closed
Both were naming nits in the tests; neither needed a second pass.

$SEC_ONLY" "packages/core-custody/broker.ts"

# Round fourteen, 24 September. The outcome was matched case-insensitively
# and the revision on the security line was read case-sensitively, so a head
# written in uppercase hex read as no revision at all. The head above is all
# digits, which uppercasing cannot change, so these use one with letters.
SAVED_HEAD="$HEAD"
HEAD=abcdef0123456789abcdef0123456789abcdef01
UPPER_HEAD="$(printf '%s' "$HEAD" | tr a-f A-F)"
HEX_BLOCK="Review checkpoint
  head:        $HEAD

Code review: no findings"
run_case "an uppercase full head on the security line passes" 0 "$HEX_BLOCK

Security review: RUN AGAINST $UPPER_HEAD, NO FINDINGS" "packages/core-custody/broker.ts"
run_case "an uppercase seven-character prefix passes" 0 "$HEX_BLOCK

Security review: RUN AGAINST ${UPPER_HEAD:0:7}, NO FINDINGS" "packages/core-custody/broker.ts"
run_case "an uppercase stale revision fails" 1 "$HEX_BLOCK

Security review: RUN AGAINST FEDCBA9876543210FEDCBA9876543210FEDCBA98, NO FINDINGS" \
  "packages/core-custody/broker.ts"
HEAD="$SAVED_HEAD"


# Security review of d77b375, finding 1, 24 September. Only the contamination
# gate counted as sensitive, so a pull request changing only this checker, the
# database runner and its manifest, pins-check or the package.json scripts
# that run them passed with `not required`. A gate is the surface that decides
# what merges; a change to one needs a security review bound to the head.
NOT_REQ_BLOCK="$GOOD_BLOCK

Security review: not required: no sensitive paths changed"
SEC_HEAD_BLOCK="$GOOD_BLOCK

Security review: run against $HEAD, no findings"
for gate in scripts/review-evidence-check.mjs scripts/db-conformance.mjs scripts/pins-check.mjs \
  scripts/check.mjs tests/db/named-suites.json tests/ci/review-evidence-cases.sh \
  tests/gate/gate-cases.sh tests/licences/licence-cases.sh tests/agents/session-check-cases.sh \
  package.json pnpm-lock.yaml pnpm-workspace.yaml .dependency-cruiser.cjs commitlint.config.js \
  .gitleaks.toml vitest.config.ts docs/supply-chain-pins.md; do
  run_case "a change only to $gate needs a security review" 1 "$NOT_REQ_BLOCK" "$gate"
  run_case "a change only to $gate passes with one bound to the head" 0 "$SEC_HEAD_BLOCK" "$gate"
done
run_case "the reviewer's five gate files together need a security review" 1 "$NOT_REQ_BLOCK" \
  "scripts/review-evidence-check.mjs
scripts/db-conformance.mjs
tests/db/named-suites.json
package.json
scripts/pins-check.mjs"

# Finding 2. A contradicting outcome line written as a heading, a blockquote or
# a numbered item was not a field, so it was never read. GitHub renders each of
# them as an ordinary line; so does this check now. Sol's recheck of 356dbe5
# added a checklist item, and bold that closes after the colon.
P2=$'\n\n'
CUSTODY=packages/core-custody/broker.ts
run_case "a stale security line written as a heading fails" 1 "$SEC_HEAD_BLOCK$P2### Security review: run against $OTHER, 2 findings, 1 closed" "$CUSTODY"
run_case "a rejected security line in a blockquote fails" 1 "$SEC_HEAD_BLOCK$P2> Security review: rejected" "$CUSTODY"
run_case "a rejected security line as a checklist item fails" 1 "$SEC_HEAD_BLOCK$P2- [ ] Security review: rejected" "$CUSTODY"
run_case "a numbered code-review line asking for changes fails" 1 "$GOOD_BLOCK${P2}1. Code review: changes requested" "README.md"
run_case "a ticked checklist code line asking for changes fails" 1 "$GOOD_BLOCK$P2* [x] Code review: changes requested" "README.md"
run_case "a bold code-review line in a list inside a quote fails" 1 "$GOOD_BLOCK$P2> - **Code review:** 3 findings open" "README.md"
run_case "an underscored bad code-review line fails" 1 "$GOOD_BLOCK${P2}__Code review__: not run" "README.md"
run_case "a good security line written as a heading fails: a field counts only on a top-level plain line" 1 "$GOOD_BLOCK$P2## Security review: run against $HEAD, no findings" "$CUSTODY"
run_case "bold closing after the colon passes" 0 "$GOOD_BLOCK$P2**Security review:** run against $HEAD, no findings" "$CUSTODY"
run_case "bold closing after the colon still reads a stale revision" 1 "$GOOD_BLOCK$P2**Security review:** run against $OTHER, no findings" "$CUSTODY"
run_case "a bold whole line in a checklist fails: a field counts only on a top-level plain line" 1 "$BARE_BLOCK$P2- [x] **Code review: no findings.**$NOT_SENSITIVE" "README.md"
# An unclosed comment hides everything after it from the merger, and the check
# read it anyway. Fail closed: an unclosed comment runs to the end of the body.
run_case "the only security line inside an unclosed comment fails" 1 "$GOOD_BLOCK$P2<!--
Security review: run against $HEAD, no findings" "$CUSTODY"
run_case "the only code-review line inside an unclosed comment fails" 1 "Review checkpoint
  head:        $HEAD$P2<!-- a note the author never closed
Code review: no findings" "README.md"

# Finding 3. The checkpoint head was compared case-sensitively while the
# security line's was not, so an uppercase checkpoint head was a false red.
SAVED_HEAD="$HEAD"
HEAD=abcdef0123456789abcdef0123456789abcdef01
UPPER_HEAD="$(printf '%s' "$HEAD" | tr a-f A-F)"
CODE_OK="${P2}Code review: no findings"
run_case "an uppercase checkpoint head passes" 0 "Review checkpoint
  head:        $UPPER_HEAD$CODE_OK$NOT_SENSITIVE" "README.md"
run_case "an uppercase seven-character checkpoint prefix passes" 0 "Review checkpoint
  head:        ${UPPER_HEAD:0:7}$CODE_OK$NOT_SENSITIVE" "README.md"
run_case "an uppercase stale checkpoint head still fails" 1 "Review checkpoint
  head:        FEDCBA9876543210FEDCBA9876543210FEDCBA98$CODE_OK" "README.md"
HEAD="$SAVED_HEAD"

# Security rerun at 356dbe5, N1: the widened prefix split a run of `#` every
# possible way, so 40 of them took 41.8 s. Each body must finish in 5 s; the
# watchdog kills a run that does not, and a killed run is a failure.
timed_case() {
  local label="$1" body="$2" pid watchdog status
  PR_BODY="$body" HEAD_SHA="$HEAD" CHANGED_FILES="$CUSTODY" node "$CHECKER" >/dev/null 2>&1 &
  pid=$!
  ( sleep 5; kill "$pid" 2>/dev/null ) &
  watchdog=$!
  wait "$pid"; status=$?
  kill "$watchdog" 2>/dev/null; wait "$watchdog" 2>/dev/null
  if [ "$status" -le 2 ]; then pass "$label"; else fail "$label" "killed after 5 s (exit $status)"; fi
}
many() { local s=""; for _ in $(seq 1 "$2"); do s="$s$1"; done; printf '%s' "$s"; }
timed_case "a line of 45 '#' finishes in time" "$SEC_HEAD_BLOCK$P2$(many '#' 45)x"
timed_case "5000 '#', '*', '> ', '- [ ] ' and '1. ' prefixes finish in time" "$SEC_HEAD_BLOCK$P2$(many '#' 5000)x
$(many '*' 5000)x
$(many '> ' 5000)x
$(many '- [ ] ' 5000)x
$(many '1. ' 5000)x
$(many '# ' 5000)Security review x"
run_case "a line of 9 '#' is still read as a field" 1 "$SEC_HEAD_BLOCK$P2######### Security review: rejected" "$CUSTODY"

# The template's other advertised wording, read off the file itself so the two
# cannot drift apart again without this case saying so.
if [ -f "$TEMPLATE" ]; then
  case "$(cat "$TEMPLATE")" in
    *"every finding it raised is closed"*"<N> findings, <N> closed"*"not required: no sensitive paths changed"*)
      pass "the template still advertises the wording these cases assert" ;;
    *) fail "the template still advertises the wording these cases assert" \
      "the template's passing wording moved; the cases above now prove nothing about it" ;;
  esac
  run_case "the template's second advertised wording passes" 0 "$BARE_BLOCK

Code review: every finding it raised is closed$NOT_SENSITIVE" "README.md"
fi

# Copilot on PR A, C4: GitHub shows fenced code as code, not as a field, and
# a body whose only outcomes sat inside a fence passed. Fields inside a fence
# are not read. The checkpoint block, which the template ships inside a
# fence, still is.
FENCE='```'
run_case "a code-review outcome only inside a fenced block fails" 1 "$BARE_BLOCK$P2$FENCE
Code review: no findings
$FENCE$NOT_SENSITIVE" "README.md"
run_case "a security outcome only inside a tilde fence fails" 1 "$GOOD_BLOCK$P2~~~ text
Security review: run against $HEAD, no findings
~~~" "$CUSTODY"
run_case "a security outcome inside an unclosed fence fails" 1 "$GOOD_BLOCK$P2$FENCE
Security review: run against $HEAD, no findings" "$CUSTODY"
run_case "a fenced checkpoint with its outcomes outside the fence passes" 0 "$FENCE
Review checkpoint
  head:        $HEAD
$FENCE
Code review: no findings
Security review: run against $HEAD, no findings" "$CUSTODY"

# Sol's recheck of 8eb0983 (C4, P2). A line indented four spaces is an
# indented code line, not a fence opener (CommonMark allows 0 to 3), so the
# outcome lines after it are visible fields. And a comment opener inside a
# fenced sample is literal code, so it cannot swallow the closing fence.
run_case "a four-space-indented backtick line opens no fence" 0 "$BARE_BLOCK$P2    $FENCE
Code review: no findings
Security review: not required: no sensitive paths changed" "README.md"
run_case "a comment opener inside a fence does not hide what follows the fence" 0 "$BARE_BLOCK$P2~~~
<!-- example
~~~
-->
Code review: no findings
Security review: not required: no sensitive paths changed" "README.md"
# And the other way round: a fence line inside a comment is hidden with it,
# so it opens nothing and the outcomes after the comment stay visible.
run_case "a fence line inside a comment opens no fence" 0 "$BARE_BLOCK$P2<!--
$FENCE
-->
Code review: no findings
Security review: not required: no sensitive paths changed" "README.md"

# CQ-13, product issue 42: the other company's record, for this head, approving.
OK_BODY="$GOOD_BLOCK$NOT_SENSITIVE"
record() { printf 'Reviewer: Sol (Codex)\nModel: %s\nHead SHA: %s\nVerdict: %s\n\n' "$1" "$2" "$3"; }
SAVED="$RECORD"
RECORD="$(record gpt-6-sol "$HEAD" approve)"$'\n\n'
run_case "CQ-13 review record bound to head: a record for this head passes" 0 "$OK_BODY" "README.md"
RECORD=""
run_case "CQ-13 review record bound to head: no record fails" 1 "$OK_BODY" "README.md"
RECORD="$(record gpt-6-sol "$OTHER" approve)"$'\n\n'
run_case "CQ-13 review record bound to head: a record for an older head fails" 1 "$OK_BODY" "README.md"
RECORD="$(record gpt-6-sol "$HEAD" approve)"$'\n\n'"$(record gpt-6-sol "$OTHER" approve)"$'\n\n'
run_case "CQ-13 review record bound to head: a second record for an older head fails" 1 "$OK_BODY" "README.md"
RECORD="$(record claude-opus-5-5 "$HEAD" approve)"$'\n\n'
run_case "CQ-13 review record bound to head: the builder's own company fails" 1 "$OK_BODY" "README.md"
RECORD="$(record some-model "$HEAD" approve)"$'\n\n'
run_case "CQ-13 review record bound to head: a model of no known company fails" 1 "$OK_BODY" "README.md"
RECORD="$(record gpt-6-sol "$HEAD" 'changes requested')"$'\n\n'
run_case "CQ-13 review record bound to head: a verdict asking for changes fails" 1 "$OK_BODY" "README.md"
RECORD="$(record REPLACE-WITH-OUTCOME '<head sha>' REPLACE-WITH-OUTCOME)"$'\n\n'
run_case "CQ-13 review record bound to head: the template's placeholders fail" 1 "$OK_BODY" "README.md"
RECORD="<!--"$'\n'"$(record gpt-6-sol "$HEAD" approve)"$'\n'"-->"$'\n\n'
run_case "CQ-13 review record bound to head: a record inside a comment fails" 1 "$OK_BODY" "README.md"
RECORD="$SAVED"

# CQ-13, product issue 48: CommonMark indented code is code, a list item's
# indented continuation is not.
run_case "CQ-13 indented code not a field: four spaces after a blank line" 1 "$OK_BODY$P2    Code review: changes requested" "README.md"
run_case "CQ-13 indented code not a field: a tab after a blank line" 1 "$OK_BODY$P2"$'\t'"Security review: rejected" "README.md"
run_case "CQ-13 indented code not a field: after another indented-code line" 1 "$OK_BODY$P2    example
    Code review: changes requested" "README.md"
run_case "CQ-13 list continuation is a field: after a blank line in the item" 1 "$OK_BODY$P2- Outcomes

    Code review: changes requested" "README.md"
run_case "CQ-13 list continuation is a field: a paragraph's indented next line" 1 "$OK_BODY${P2}Outcomes
    Code review: changes requested" "README.md"

# CQ-13 fix, Sol's first CQ-13 review: an `Agent-model:` may name its company first.
# The builders' companies are all refused, and one of no known company fails.
BUILDER="OpenAI/gpt-6-sol"
run_case "CQ-13 review record bound to head: a company-named Agent-model refuses its own company" 1 "$OK_BODY" "README.md"
RECORD="$(record claude-opus-5-5 "$HEAD" approve)"$'\n\n'
run_case "CQ-13 review record bound to head: a company-named Agent-model accepts another company" 0 "$OK_BODY" "README.md"
RECORD="$SAVED"
BUILDER="claude-opus-5-5
Anthropic/claude-opus-5-5
OpenAI/gpt-6-sol"
run_case "CQ-13 review record bound to head: every builder's company is refused" 1 "$OK_BODY" "README.md"
BUILDER="some-model"
run_case "CQ-13 review record bound to head: an Agent-model of no known company fails" 1 "$OK_BODY" "README.md"
BUILDER=claude-opus-5-5

# CQ-13 fix, Sol's first CQ-13 review: `<!--` inside indented or fenced code is code,
# and hides no later line.
LATE="${P2}Code review: changes requested"
run_case "CQ-13 code hides no field: an indented code line opening a comment" 1 "$OK_BODY$P2    <!-- sample$LATE" "README.md"
run_case "CQ-13 code hides no field: a tab-indented code line opening a comment" 1 "$OK_BODY$P2"$'\t'"<!--$LATE" "README.md"
run_case "CQ-13 code hides no field: a comment opening on a later code line" 1 "$OK_BODY$P2    sample
    <!--$LATE" "README.md"
run_case "CQ-13 code hides no field: a fence inside a list item" 1 "$OK_BODY$P2- Sample

    $FENCE
    <!--
    $FENCE$LATE" "README.md"
run_case "CQ-13 code hides no field: a heading closes the list before an indented fence" 1 "$OK_BODY$P2- Sample
# Heading
    $FENCE$LATE" "README.md"
run_case "CQ-13 code hides no field: indented code opening a comment after a heading" 1 "$OK_BODY$P2# Heading
    <!--$LATE" "README.md"
run_case "CQ-13 code hides no field: indented code opening a comment after a closing fence" 1 "$OK_BODY$P2$FENCE
sample
$FENCE
    <!--$LATE" "README.md"
# CQ-13 fix 2, Sol's second CQ-13 review: a lone `====` is paragraph text, which indented
# code cannot interrupt; only under paragraph text is it a heading's underline.
run_case "CQ-13 code hides no field: a lone equals line is text, not a break" 1 "$OK_BODY$P2====
    Code review: changes requested" "README.md"
run_case "CQ-13 code hides no field: an indented equals line continues the paragraph" 1 "$OK_BODY${P2}Title
    ====
    Code review: changes requested" "README.md"
run_case "CQ-13 code hides no field: a heading's equals underline still ends the paragraph" 1 "$OK_BODY${P2}Title
====
    Code review: changes requested" "README.md"
# CQ-13 fix 2: an opening comment mark inside an inline code span is code.
run_case "CQ-13 code hides no field: a comment mark inside a code span" 1 "$OK_BODY${P2}Sample \`<!--\` text$LATE" "README.md"
run_case "CQ-13 code hides no field: a comment mark inside a double-backtick span" 1 "$OK_BODY${P2}Sample \`\` \` <!-- \`\` text$LATE" "README.md"
run_case "CQ-13 code hides no field: a comment after a closed code span still hides" 1 "$OK_BODY${P2}Sample \`x\` <!--$LATE
-->" "README.md"
run_case "CQ-13 code hides no field: an unclosed backtick does not stop a comment" 1 "$OK_BODY${P2}Sample \` <!--$LATE
-->" "README.md"
run_case "CQ-13 code hides no field: a comment opened before a code span still hides" 1 "$OK_BODY${P2}Sample <!-- \`x\`$LATE
-->" "README.md"
run_case "CQ-13 code hides no field: a real comment still hides" 1 "$OK_BODY$P2<!--$LATE
-->" "README.md"
run_case "CQ-13 code hides no field: a list item's continuation still opens a comment" 1 "$OK_BODY$P2- Sample

    <!--$LATE
-->" "README.md"

# A standalone equals line is paragraph text, so the next indented line is
# paragraph continuation and its review outcome remains visible.
run_case "Sol proof, criterion 10: a standalone equals line keeps an indented review outcome visible" 1 "$OK_BODY$P2====
    Code review: changes requested" "README.md"
run_case "Sol proof, criterion 10: an outdented equals line after a list keeps an indented review outcome visible" 1 "$OK_BODY$P2- Item
====
    Code review: changes requested" "README.md"

# CQ-13 fix 4, fail closed: a case whose field line is hidden fails, however
# it is hidden. The cases that asserted a hidden field passes now expect 1.
# CQ-13 fix 3: an underline sits in its paragraph's own container. A lazy
# line, outdented from a list item or unquoted after quoted text, is text.
run_case "CQ-13 code hides no field: a lazy equals line after a quote keeps an indented outcome visible" 1 "$OK_BODY$P2> Quote
====
    Code review: changes requested" "README.md"
run_case "CQ-13 code hides no field: a second lazy equals line after a quote is text too" 1 "$OK_BODY$P2> Quote
====
====
    Code review: changes requested" "README.md"
run_case "CQ-13 code hides no field: a quote interrupting a paragraph underlines its own text" 1 "$OK_BODY${P2}Text
> Quote
> ====
    Code review: changes requested" "README.md"
run_case "CQ-13 code hides no field: an equals line under a list item's text still underlines it" 1 "$OK_BODY$P2- Item
  ====
      Code review: changes requested" "README.md"
run_case "CQ-13 code hides no field: a quoted equals line under quoted text is an underline" 1 "$OK_BODY$P2> Quote
> ====
    Code review: changes requested" "README.md"
run_case "Sol proof, criterion 10: a nested quote outdent keeps an indented review outcome visible" 1 "$OK_BODY$P2> > Quote
> ====
    Code review: changes requested" "README.md"

# CQ-13 fix 4, fail closed: every raw line carrying a review field must be
# one the reader counts as visible.
run_case "CQ-13 fail closed: a field line in a code span fails" 1 "$OK_BODY$P2\`Code review: changes requested\`" "README.md"
run_case "CQ-13 fail closed: a field line in a fence fails" 1 "$OK_BODY$P2$FENCE
Verdict: changes requested
$FENCE" "README.md"
run_case "CQ-13 fail closed: a hyphenated record field fails" 1 "$OK_BODY${P2}Head-SHA: $OTHER" "README.md"
run_case "CQ-13 fail closed: prose naming a field mid-line passes" 0 "$OK_BODY${P2}The body keeps one Code review: line per head." "README.md"
run_case "CQ-13 fail closed: a line naming the model and tool passes" 0 "$OK_BODY$P2- Model and tool: claude-opus-5-5, Claude Code" "README.md"
LONG="$(printf '[x] 1. %.0s' $(seq 1 4000))"
run_case "CQ-13 fail closed: a long run of checkbox and number marks reads in time" 0 "$OK_BODY$P2$LONG" "README.md"

RECORD=""
run_case "Sol proof, criterion 6: a review record inside raw HTML code cannot satisfy the gate" 1 "$OK_BODY$P2<pre>
Reviewer: Sol (Codex)
Model: gpt-6-sol
Head SHA: $HEAD
Verdict: approve
</pre>" "README.md"
RECORD="$SAVED"

# CQ-13 fix 5, the orchestrator's ruling on Sol's fifth review: a review field
# counts only on a top-level plain line. The good record sits only inside a
# container here, so nothing operative is left and the check fails.
REC="$(record gpt-6-sol "$HEAD" approve)"
RECORD=""
run_case "CQ-13 top level only: a record inside a details block fails" 1 "$OK_BODY$P2<details>
<summary>Record</summary>

$REC

</details>" "README.md"
run_case "CQ-13 top level only: a record in a list fails" 1 "$OK_BODY$P2$(printf '%s\n' "$REC" | sed 's/^/- /')" "README.md"
run_case "CQ-13 top level only: a record in a quote fails" 1 "$OK_BODY$P2$(printf '%s\n' "$REC" | sed 's/^/> /')" "README.md"
run_case "CQ-13 top level only: a record as table rows fails" 1 "$OK_BODY$P2| a | b |
| - | - |
$REC" "README.md"
run_case "CQ-13 top level only: a record under a setext underline fails" 1 "$OK_BODY$P2$REC
---" "README.md"
run_case "CQ-13 top level only: a record lazily continuing a list item fails" 1 "$OK_BODY$P2- Item
$REC" "README.md"
run_case "CQ-13 top level only: a record inside a code span across lines fails" 1 "$OK_BODY$P2\`\`start
$REC
end\`\`" "README.md"
run_case "CQ-13 top level only: a record after a closed details block fails: no raw HTML" 1 "$OK_BODY$P2<details>
<summary>More</summary>

Notes.

</details>

$REC" "README.md"
run_case "CQ-13 top level only: a record after a template comment passes" 0 "$OK_BODY$P2<!-- Fill in the record below. -->

$REC" "README.md"
RECORD="$SAVED"

RECORD=""
run_case "Sol proof, criterion 6: a review record inside an inline HTML code tag cannot satisfy the gate" 1 "$OK_BODY${P2}Example <code>
Reviewer: Sol (Codex)
Model: gpt-6-sol
Head SHA: $HEAD
Verdict: approve
</code>" "README.md"
RECORD="$SAVED"

# CQ-13 fix 6, the orchestrator's ruling on Sol's sixth review: no raw HTML tag
# anywhere in the body; comments alone are allowed. Text in a code span or a
# fence is literal, not HTML (the addendum), so placeholders there pass.
run_case "CQ-13 no raw HTML: a harmless tag elsewhere in the body fails" 1 "$OK_BODY${P2}Line one<br>line two." "README.md"
run_case "CQ-13 no raw HTML: a closing tag alone fails" 1 "$OK_BODY$P2</div>" "README.md"
run_case "CQ-13 no raw HTML: a declaration fails" 1 "$OK_BODY$P2<!DOCTYPE html>" "README.md"
run_case "CQ-13 no raw HTML: a placeholder in plain text fails" 1 "$OK_BODY${P2}The canary is <canary> here." "README.md"
run_case "CQ-13 no raw HTML: a tag in indented code fails" 1 "$OK_BODY$P2    <kbd>x</kbd>" "README.md"
run_case "CQ-13 no raw HTML: a tag after an unclosed backtick fails" 1 "$OK_BODY${P2}A \` then <b>bold</b>." "README.md"
run_case "CQ-13 no raw HTML: a placeholder in a code span passes" 0 "$OK_BODY${P2}Replace \`<head sha>\` and \`<uuid>\` here." "README.md"
run_case "CQ-13 no raw HTML: a tag leading a line ends a code span and fails" 1 "$OK_BODY${P2}See \`\`start
<div> end\`\` here." "README.md"
run_case "CQ-13 no raw HTML: a tag in a code span across lines passes" 0 "$OK_BODY${P2}See \`\`start
then <b>x</b> end\`\` here." "README.md"
run_case "CQ-13 no raw HTML: a tag in a fence passes" 0 "$OK_BODY$P2$FENCE
<div>sample</div>
$FENCE" "README.md"
run_case "CQ-13 no raw HTML: a tag inside a comment passes" 0 "$OK_BODY$P2<!-- <div> is not used -->" "README.md"
run_case "CQ-13 no raw HTML: an autolink passes" 0 "$OK_BODY${P2}See <https://example.com/a> for more." "README.md"
run_case "CQ-13 no raw HTML: a comparison with spaces passes" 0 "$OK_BODY${P2}When a < b and c > d, stop." "README.md"

RECORD=""
run_case "Sol proof, criterion 6: a setext boundary cannot hide an inline HTML review record" 1 "$OK_BODY${P2}Text \`open
---
Example <code>close\`
Reviewer: Sol (Codex)
Model: gpt-6-sol
Head SHA: $HEAD
Verdict: approve" "README.md"
RECORD="$SAVED"
run_case "CQ-13 no raw HTML: a tag after a setext boundary fails" 1 "$OK_BODY${P2}Text \`open
---
Example <br>close\`" "README.md"

# CQ-13 fix 7, the orchestrator's ruling on Sol's seventh review: backticks
# never pair across a block boundary of any kind, and every tag form fails.
run_case "CQ-13 no raw HTML: a void tag after a heading's open backtick fails" 1 "$OK_BODY$P2# Title \`open
Text <br> close\`" "README.md"
run_case "CQ-13 no raw HTML: a tag after a thematic break fails" 1 "$OK_BODY${P2}Text \`open
***
More <br> close\`" "README.md"
run_case "CQ-13 no raw HTML: a tag in a table row after an open backtick fails" 1 "$OK_BODY$P2| a \`x |
| - |
| <br> y\` |" "README.md"
run_case "CQ-13 no raw HTML: a tag after a list item's open backtick fails" 1 "$OK_BODY${P2}Text \`open
- item <br> close\`" "README.md"
run_case "CQ-13 no raw HTML: a self-closing void tag fails" 1 "$OK_BODY${P2}Line one<br/>line two." "README.md"
run_case "CQ-13 no raw HTML: a void tag with attributes fails" 1 "$OK_BODY${P2}An image <img src=\"x.png\" alt=\"x\"> here." "README.md"

# Issue 88: the body is read by a real CommonMark parser (markdown-it, pinned),
# so what GitHub shows and what the check reads are the same tree. A line that
# renders as a field and is not a counted plain field fails, whichever way it
# was spelled.
run_case "FU88 parser: a field spelled with an escaped colon fails" 1 "$OK_BODY${P2}Code review\: changes requested" "README.md"
run_case "FU88 parser: a field spelled with an entity fails" 1 "$OK_BODY${P2}Code&#32;review: changes requested" "README.md"
run_case "FU88 parser: a field as link text fails" 1 "$OK_BODY$P2[Code review: changes requested](https://example.com)" "README.md"
run_case "FU88 parser: a field struck through fails" 1 "$OK_BODY$P2~~Code review: no findings~~" "README.md"
run_case "FU88 parser: a comment closed by --!> hides no tag" 1 "$OK_BODY$P2<!-- a --!> <b>x</b> -->" "README.md"
run_case "FU88 parser: an HTML block in a list item fails" 1 "$OK_BODY$P2- <div>x</div>" "README.md"
run_case "FU88 parser: an escaped tag is text and passes" 0 "$OK_BODY${P2}Write &lt;div&gt; or \\<div\\> as text." "README.md"
run_case "FU88 parser: a field on a later line of a top-level paragraph passes" 0 "$BARE_BLOCK${P2}Outcomes follow.
Code review: no findings$NOT_SENSITIVE" "README.md"

# Issue 88: a minor finding filed as a follow-up under the owner's standing
# permission is a truthful outcome, once, in one fixed form that names a real
# open issue. OPEN_ISSUES stands in for the GitHub lookup in these cases.
unset OPEN_ISSUES GH_TOKEN GITHUB_API_URL GITHUB_REPOSITORY
FU="Review checkpoint
  head:        $HEAD$P2"
fu_case() {
  local label="$1" expect="$2" line="$3" open="$4" files="${5:-README.md}" tail="$NOT_SENSITIVE"
  [ "$files" = "README.md" ] || tail="${P2}Security review: run against $HEAD, no findings"
  OPEN_ISSUES="$open" run_case "FU88 follow-up: $label" "$expect" "${FU}Code review: $line$tail" "$files"
}
fu_case "'3 findings, 2 closed, 1 filed as follow-up #88' with #88 open passes" 0 "3 findings, 2 closed, 1 filed as follow-up #88" "88"
fu_case "'1 finding, 0 closed, 1 filed as follow-up #88' passes" 0 "1 finding, 0 closed, 1 filed as follow-up #88." "12 88"
fu_case "any case passes" 0 "2 Findings, 1 Closed, 1 Filed As Follow-Up #88" "88"
fu_case "counts that do not add up fail" 1 "3 findings, 1 closed, 1 filed as follow-up #88" "88"
fu_case "more filed than raised fails" 1 "1 finding, 0 closed, 2 filed as follow-up #88" "88"
fu_case "none filed fails" 1 "2 findings, 2 closed, 0 filed as follow-up #88" "88"
fu_case "a noun that disagrees fails" 1 "1 findings, 0 closed, 1 filed as follow-up #88" "88"
fu_case "an issue that is not open fails" 1 "2 findings, 1 closed, 1 filed as follow-up #99" "88"
fu_case "no issue number fails" 1 "2 findings, 1 closed, 1 filed as follow-up" "88"
fu_case "two issues fail: one form, one issue" 1 "2 findings, 0 closed, 2 filed as follow-up #88 and #89" "88 89"
fu_case "a closed issue behind a spaced full stop still fails" 1 "2 findings, 1 closed, 1 filed as follow-up #99 ." "88"
fu_case "a sensitive change may file a code finding" 0 "2 findings, 1 closed, 1 filed as follow-up #88" "88" "$CUSTODY"
run_case "FU88 follow-up: no issue list and no repository to ask fails" 1 "${FU}Code review: 2 findings, 1 closed, 1 filed as follow-up #88$NOT_SENSITIVE" "README.md"
OPEN_ISSUES="88" run_case "FU88 follow-up: the security line has no follow-up form" 1 "${FU}Code review: no findings${P2}Security review: run against $HEAD, 2 findings, 1 closed, 1 filed as follow-up #88" "$CUSTODY"

# Without OPEN_ISSUES the check asks GitHub. A local stand-in answers here:
# #5 open, #6 closed, #7 a pull request, anything else 404.
PORT_FILE="$(mktemp)"
node -e '
  const http = require("node:http");
  const rows = { 5: { state: "open" }, 6: { state: "closed" }, 7: { state: "open", pull_request: {} } };
  const s = http.createServer((req, res) => {
    const m = /^\/repos\/o\/r\/issues\/(\d+)$/.exec(req.url);
    const ok = req.headers.authorization === "Bearer t" && m && rows[m[1]];
    res.writeHead(ok ? 200 : 404, { "content-type": "application/json" });
    res.end(JSON.stringify(ok ? rows[m[1]] : { message: "Not Found" }));
  });
  s.listen(0, "127.0.0.1", () => require("node:fs").writeFileSync(process.argv[1], String(s.address().port)));
' "$PORT_FILE" &
SERVER=$!
for _ in $(seq 1 50); do [ -s "$PORT_FILE" ] && break; sleep 0.1; done
api_case() {
  GITHUB_API_URL="http://127.0.0.1:$(cat "$PORT_FILE")" GITHUB_REPOSITORY=o/r GH_TOKEN=t \
    run_case "FU88 follow-up, asking GitHub: $1" "$2" "${FU}Code review: 2 findings, 1 closed, 1 filed as follow-up #$3$NOT_SENSITIVE" "README.md"
}
api_case "an open issue passes" 0 5
api_case "a closed issue fails" 1 6
api_case "a pull request is not an issue and fails" 1 7
api_case "a missing issue fails" 1 404
kill "$SERVER" 2>/dev/null; wait "$SERVER" 2>/dev/null; rm -f "$PORT_FILE"

run_case "Sol proof, criterion 1: a review outcome inside a multiline link is not a plain line" 1 "$BARE_BLOCK${P2}[link starts
Code review: no findings
link ends](https://example.com)$NOT_SENSITIVE" "README.md"
run_case "Sol proof, criterion 1: a review outcome inside multiline strikethrough is not a plain line" 1 "$BARE_BLOCK${P2}~~struck text starts
Code review: no findings
struck text ends~~$NOT_SENSITIVE" "README.md"

# Fix 1 for #92, the class behind criterion 1: any markup pair open across a
# line break wraps the line, whatever the pair is.
run_case "FU88 open markup: a field inside multiline emphasis fails" 1 "$BARE_BLOCK${P2}*emphasis starts
Code review: no findings
emphasis ends*$NOT_SENSITIVE" "README.md"
run_case "FU88 open markup: a field inside multiline strong emphasis fails" 1 "$BARE_BLOCK${P2}**strong starts
Code review: no findings
strong ends**$NOT_SENSITIVE" "README.md"
run_case "FU88 open markup: a field line opening emphasis closed on the next line fails" 1 "$BARE_BLOCK${P2}**Code review: no findings
still strong**$NOT_SENSITIVE" "README.md"
run_case "FU88 open markup: a field line closing emphasis opened above fails" 1 "$BARE_BLOCK${P2}*emphasis starts
Code review: no findings*$NOT_SENSITIVE" "README.md"
run_case "FU88 open markup: a link inside multiline emphasis still fails" 1 "$BARE_BLOCK${P2}*see [the notes](https://example.com)
Code review: no findings
done*$NOT_SENSITIVE" "README.md"
run_case "FU88 open markup: emphasis closed on an earlier line leaves the field plain" 0 "$BARE_BLOCK${P2}*A note* first.
Code review: no findings$NOT_SENSITIVE" "README.md"

# Owner, 1 October 2026 (Sol off the path until about 4 October): the other
# company's record may instead be an explicit owed mark, the `needs-sol`
# label and a top-level `Sol-owed:` line naming the stage1/SOL-OWED.md row.
# Nothing else relaxes: the code-review line, and on a sensitive path the
# security review bound to the head, are still required.
SAVED="$RECORD"
RECORD=""
OWED_LINE="Sol-owed: stage1/SOL-OWED.md 1c51169..${HEAD:0:7}"
OWED_SEC="$BARE_BLOCK${P2}Code review: no findings

Security review: run against $HEAD, no findings."
GATE=scripts/review-evidence-check.mjs
LABELS="needs-sol"
run_case "Sol owed: the label and the line stand in for the record" 0 "$OWED_SEC$P2$OWED_LINE" "$GATE"
run_case "Sol owed: a row id names the row as well as a range" 0 "$OWED_SEC${P2}Sol-owed: stage1/SOL-OWED.md MAIN-GATE-1" "$GATE"
run_case "Sol owed: with the label but no line fails" 1 "$OWED_SEC" "$GATE"
run_case "Sol owed: without the security review on a sensitive path fails" 1 "$GOOD_BLOCK$P2$OWED_LINE" "$GATE"
run_case "Sol owed: with a security review for another head fails" 1 "$BARE_BLOCK${P2}Code review: no findings

Security review: run against $OTHER, no findings.$P2$OWED_LINE" "$GATE"
run_case "Sol owed: without the code-review line fails" 1 "$BARE_BLOCK${P2}Security review: run against $HEAD, no findings.$P2$OWED_LINE" "$GATE"
run_case "Sol owed: a line that is not the grammar fails" 1 "$OWED_SEC${P2}Sol-owed: pending" "$GATE"
run_case "Sol owed: a line naming another file fails" 1 "$OWED_SEC${P2}Sol-owed: stage1/TODO.md MAIN-GATE-1" "$GATE"
run_case "Sol owed: a line in a list is not counted" 1 "$OWED_SEC$P2- $OWED_LINE" "$GATE"
run_case "Sol owed: a line inside a comment is not counted" 1 "$OWED_SEC$P2<!--
$OWED_LINE
-->" "$GATE"
RECORD="$(record REPLACE-WITH-OUTCOME '<head sha>' REPLACE-WITH-OUTCOME)"$'\n\n'
run_case "Sol owed: a record line left beside the mark fails" 1 "$OWED_SEC$P2$OWED_LINE" "$GATE"
RECORD="$(record gpt-6-sol "$OTHER" approve)"$'\n\n'
run_case "Sol owed: a record for an older head beside the mark fails" 1 "$OWED_SEC$P2$OWED_LINE" "$GATE"
RECORD=""
LABELS="needs sol"
run_case "Sol owed: a label spelled otherwise fails" 1 "$OWED_SEC$P2$OWED_LINE" "$GATE"
LABELS=""
run_case "Sol owed: without the label fails" 1 "$OWED_SEC$P2$OWED_LINE" "$GATE"
RECORD="$SAVED"
run_case "Sol owed: a Sol record is still accepted as today" 0 "$OWED_SEC" "$GATE"
run_case "Sol owed: a Sol record beside an owed line without the label fails" 1 "$OWED_SEC$P2$OWED_LINE" "$GATE"
LABELS="needs-sol"
run_case "Sol owed: a Sol record with the label and no line is still accepted" 0 "$OWED_SEC" "$GATE"
run_case "Sol owed: a Sol record beside the mark and the label is read as the record" 0 "$OWED_SEC$P2$OWED_LINE" "$GATE"
RECORD=""
# Opus review of b4ee1fa: the mark keeps rule 3's other checks. A range names
# this head at its end, and Sol is owed only for work another company built.
run_case "Sol owed: a range ending at another head fails" 1 "$OWED_SEC${P2}Sol-owed: stage1/SOL-OWED.md 1c51169..${OTHER:0:7}" "$GATE"
run_case "Sol owed: a range ending at the full head passes" 0 "$OWED_SEC${P2}Sol-owed: stage1/SOL-OWED.md 1c51169..$HEAD" "$GATE"
run_case "Sol owed: text after the row id fails" 1 "$OWED_SEC${P2}Sol-owed: stage1/SOL-OWED.md MAIN-GATE-1 later" "$GATE"
run_case "Sol owed: one bad line among good ones fails" 1 "$OWED_SEC$P2$OWED_LINE${P2}Sol-owed: pending" "$GATE"
BUILDER=gpt-6-sol
run_case "Sol owed: work Sol's own company built cannot owe Sol" 1 "$OWED_SEC$P2$OWED_LINE" "$GATE"
BUILDER="claude-opus-5-5
codex"
run_case "Sol owed: work partly built by Sol's company cannot owe Sol" 1 "$OWED_SEC$P2$OWED_LINE" "$GATE"
BUILDER=claude-opus-5-5
RECORD="$SAVED"
LABELS=""

fi

# Owner epoch enables review deferral only for internal Stage 1. No review
# outcomes or reviewer records are supplied by these fixtures.
RECORD=""
BUILDER=gpt-6.1-sol
DEFER_BASE="$OTHER"
DEFER_EPOCH=DOMAINFIRST20261008
LABELS=$'needs-second-model\nunreviewed'
DEFERRAL="Review deferral: DOMAINFIRST20261008 internal-stage1 $OTHER..$HEAD stage1/SOL-OWED.md"
DEFER_CHECKPOINT="Review checkpoint
  head: $HEAD"
# P2 is also needed when this focused group runs alone.
P2=$'\n\n'
FENCE='```'
DEFER_BODY="$DEFER_CHECKPOINT$P2$DEFERRAL"
EXPECT_TEXT="REVIEW DEFERRED INTERNAL STAGE1"
run_case "domain first: Sol build passes without any review approval or outcome" 0 "$DEFER_BODY" "scripts/review-evidence-check.mjs"
EXPECT_TEXT=""
DEFER_EPOCH=""
run_case "domain first: absent trusted epoch refuses Sol deferral" 1 "$DEFER_BODY" "scripts/review-evidence-check.mjs"
DEFER_EPOCH=DOMAINFIRST20261007
run_case "domain first: mismatched trusted epoch refuses" 1 "$DEFER_BODY" "README.md"
DEFER_EPOCH=DOMAINFIRST20261008
for labels in unreviewed needs-second-model ''; do
  LABELS="$labels"
  run_case "domain first: missing or incorrect labels '$labels' refuse" 1 "$DEFER_BODY" "README.md"
done
LABELS=$'needs-sol\nunreviewed'
run_case "domain first: shared review debt label passes for an OpenAI build" 0 "$DEFER_BODY" "README.md"
LABELS=$'needs-second-model\nunreviewed'
for marker in \
  "${DEFERRAL/DOMAINFIRST20261008/DOMAINFIRST20261007}" \
  "${DEFERRAL/$HEAD/$OTHER}" \
  "${DEFERRAL/$OTHER/$HEAD}" \
  "${DEFERRAL/internal-stage1/production}" \
  "${DEFERRAL/internal-stage1/stage2}" \
  "${DEFERRAL/SOL-OWED.md/TODO.md}" \
  "$DEFERRAL later" \
  "${DEFERRAL/$HEAD/${HEAD:0:7}}" \
  "${DEFERRAL/Review deferral/Review-deferral}" \
  "${DEFERRAL/Review deferral:/Review deferral: }" \
  "$DEFERRAL." \
  "**$DEFERRAL**" \
  "- $DEFERRAL" \
  "> $DEFERRAL" \
  "## $DEFERRAL" \
  "    $DEFERRAL" \
  "\`$DEFERRAL\`" \
  "$FENCE$P2$DEFERRAL$P2$FENCE" \
  "<!--$P2$DEFERRAL$P2-->" \
  "<div>$P2$DEFERRAL$P2</div>" \
  "[${DEFERRAL}](https://example.com)" \
  "${DEFERRAL/Review deferral:/Review deferral\\:}" \
  "$DEFERRAL$P2$DEFERRAL"; do
  run_case "domain first: malformed, hidden, stale or ambiguous marker '$marker' refuses" 1 "$DEFER_CHECKPOINT$P2$marker" "README.md"
done
for claim in "Code review: no findings" "Security review: run against $HEAD, no findings" \
  "Verdict: approve" "Reviewer: someone" "Model: claude-opus-5-5" "Head SHA: $HEAD" \
  "Sol-owed: stage1/SOL-OWED.md MAIN-GATE-1" "Independently approved." \
  "The human accepted this change." "This was reviewed." "Independent approval granted." \
  "The review passed."; do
  run_case "domain first: contradictory review claim '$claim' refuses" 1 "$DEFER_BODY$P2$claim" "README.md"
done
# A pasted checkpoint names files and commit subjects; words in them are no claim.
CHECKPOINT_FENCE="$FENCE
Review checkpoint
  head:        $HEAD
  commits:     1
    53307ba15 test(gate): a slow Git read on a busy machine is not a bad approval
  files:
    tests/x/approval-at-commit.test.ts
    tests/y/accepted-and-reviewed-paths.test.ts
$FENCE"
CHECKPOINT_FILES=$'tests/x/approval-at-commit.test.ts\ntests/y/accepted-and-reviewed-paths.test.ts'
LISTED_SHA=53307ba15e0e28e4b5e0e28e4b5e0e28e4b5e0e2
COMMITS="$LISTED_SHA test(gate): a slow Git read on a busy machine is not a bad approval"
run_case "domain first: approval words in a checkpoint's paths and subjects are no claim" 0 "$CHECKPOINT_FENCE$P2$DEFERRAL" "$CHECKPOINT_FILES"
run_case "domain first: a listed path that is not a changed file is a claim" 1 "$CHECKPOINT_FENCE$P2$DEFERRAL" "tests/x/approval-at-commit.test.ts"
COMMITS="${LISTED_SHA/53307ba15/53307ba16} test(gate): a slow Git read on a busy machine is not a bad approval"
run_case "domain first: a listed commit outside the range is a claim" 1 "$CHECKPOINT_FENCE$P2$DEFERRAL" "$CHECKPOINT_FILES"
COMMITS="$LISTED_SHA test(gate): a slow Git read"
run_case "domain first: a listed commit whose subject is not its own is a claim" 1 "$CHECKPOINT_FENCE$P2$DEFERRAL" "$CHECKPOINT_FILES"
COMMITS="$LISTED_SHA test(gate): a slow Git read on a busy machine is not a bad approval"
for claim in "Approved by the second model." "The fix was reviewed." "Code review: no findings"; do
  run_case "domain first: a claim beside a checkpoint still refuses: '$claim'" 1 "$CHECKPOINT_FENCE$P2$claim$P2$DEFERRAL" "README.md"
done
# A claim line inside a fence that opens with `Review checkpoint` is neither
# a path nor a subject; #1429 says any other claim still refuses.
INSIDE="Review checkpoint
  head:        $HEAD
  commits:     1
Approved by the second model. The review passed."
run_case "domain first: a claim inside a backtick checkpoint fence still refuses" 1 "$FENCE
$INSIDE
$FENCE$P2$DEFERRAL" "README.md"
run_case "domain first: a claim inside a tilde checkpoint fence still refuses" 1 "~~~
$INSIDE
~~~$P2$DEFERRAL" "README.md"
NL=$'\n'
CRLF=$'\r\n'
LIST_IN="${INSIDE//$NL/$NL  }"
QUOTE_IN="${INSIDE//$NL/$NL> }"
INDENT_IN="${INSIDE//$NL/$NL    }"
CRLF_IN="${INSIDE//$NL/$CRLF}"
run_case "domain first: a claim inside a checkpoint fence in a list item still refuses" 1 "- $FENCE
  $LIST_IN
  $FENCE$P2$DEFERRAL" "README.md"
run_case "domain first: a claim inside a checkpoint fence in a quote still refuses" 1 "> $FENCE
> $QUOTE_IN
> $FENCE$P2$DEFERRAL" "README.md"
run_case "domain first: a claim inside a CRLF checkpoint fence still refuses" 1 "$FENCE$CRLF$CRLF_IN$CRLF$FENCE$P2$DEFERRAL" "README.md"
run_case "domain first: a claim inside a nested checkpoint fence still refuses" 1 "\`\`\`\`
$INSIDE
$FENCE
inner
$FENCE
\`\`\`\`$P2$DEFERRAL" "README.md"
run_case "domain first: control, a claim inside an indented checkpoint still refuses" 1 "    $INDENT_IN$P2$DEFERRAL" "README.md"
# R7: a claim written in the shape of a listed commit or path still claims.
for listed in "    abc1234 fix: approved by the second model" \
  "    deadbee test the review passed, no findings" \
  "    approved/" "    reviewed.ok" "    Approved.by-sol.md"; do
  run_case "domain first: a claim shaped as a listed line still refuses: '$listed'" 1 "$FENCE
Review checkpoint
  head:        $HEAD
  commits:     1
$listed
$FENCE$P2$DEFERRAL" "README.md"
done
COMMITS=""
# CI supplies no range: the listed commits are the ones Git holds in it.
LIST_FIXTURE="$(mktemp -d)"
(
  cd "$LIST_FIXTURE" && git init -q && git config user.email t@example.invalid && git config user.name t &&
    git config commit.gpgsign false && echo one > README.md && git add -A && git commit -qm base &&
    echo two > README.md && git commit -qam "test(ci): an approval word in a subject"
) || fail "the listed-commit Git fixture builds" "git failed in $LIST_FIXTURE"
LIST_BASE="$(git -C "$LIST_FIXTURE" rev-parse HEAD~1)"
LIST_HEAD="$(git -C "$LIST_FIXTURE" rev-parse HEAD)"
listed_case() {
  local label="$1" expect="$2" line="$3" output actual
  output="$(cd "$LIST_FIXTURE" && PR_BODY="$FENCE
Review checkpoint
  head:        $LIST_HEAD
  commits:     1
$line
$FENCE${P2}Review deferral: DOMAINFIRST20261008 internal-stage1 $LIST_BASE..$LIST_HEAD stage1/SOL-OWED.md" \
    PR_LABELS="$LABELS" HEAD_SHA="$LIST_HEAD" BASE_SHA="$LIST_BASE" CHANGED_FILES="README.md" \
    AGENT_MODELS="$BUILDER" OPS_INTERNAL_STAGE1_REVIEW_DEFERRAL="$DEFER_EPOCH" \
    node --import "$CLOCK" "$CHECKER" 2>&1)"
  actual=$?
  if [ "$actual" = "$expect" ]; then pass "$label"; else fail "$label" "expected exit $expect, got $actual: $output"; fi
}
listed_case "domain first: a listed commit read from Git is no claim" 0 "    ${LIST_HEAD:0:9} test(ci): an approval word in a subject"
listed_case "domain first: a listed commit Git holds under another subject is a claim" 1 "    ${LIST_HEAD:0:9} test(ci): approved by the second model"
rm -rf "$LIST_FIXTURE"
for hidden in "- $DEFERRAL" "> $DEFERRAL" "\`$DEFERRAL\`" "<!--$P2$DEFERRAL$P2-->"; do
  run_case "domain first: valid marker plus hidden second marker refuses" 1 "$DEFER_BODY$P2$hidden" "README.md"
done
DEFER_EPOCH="DOMAINFIRST20261008 "
run_case "domain first: whitespace in trusted epoch refuses" 1 "$DEFER_BODY" "README.md"
DEFER_EPOCH=DOMAINFIRST20261008
# Even with the trusted epoch, an ordinary fully reviewed PR uses normal rules.
BUILDER=claude-opus-5-5
RECORD="Reviewer: Sol
Model: gpt-6-sol
Head SHA: $HEAD
Verdict: approve

"
run_case "domain first: trusted epoch without marker retains normal evidence" 0 "$DEFER_CHECKPOINT

Code review: no findings
Security review: run against $HEAD, no findings" "scripts/review-evidence-check.mjs"
RECORD=""
BUILDER=gpt-6.1-sol
run_case "domain first: no checkpoint still refuses" 1 "$DEFERRAL" "README.md"
run_case "domain first: stale checkpoint still refuses" 1 "Review checkpoint
  head: $OTHER$P2$DEFERRAL" "README.md"
run_case "domain first: missing marker still refuses" 1 "$DEFER_CHECKPOINT" "README.md"
DEFER_BASE=""
run_case "domain first: missing range base refuses" 1 "$DEFER_BODY" "README.md"
DEFER_BASE="$OTHER"
BUILDER=unknown-model
run_case "domain first: unknown builder company refuses" 1 "$DEFER_BODY" "README.md"
BUILDER=""
run_case "domain first: missing builder provenance refuses" 1 "$DEFER_BODY" "README.md"
BUILDER=$'gpt-6.1-sol\nclaude-opus-5-5'
LABELS=$'needs-second-model\nneeds-sol\nunreviewed'
run_case "domain first: truthful mixed builder companies pass" 0 "$DEFER_BODY" "README.md"
for labels in $'needs-second-model\nunreviewed' $'needs-sol\nunreviewed'; do
  LABELS="$labels"
  run_case "domain first: a build by both companies owes both reviews, not only '${labels%%$'\n'*}'" 1 "$DEFER_BODY" "README.md"
done
LABELS=$'needs-second-model\nunreviewed'
BUILDER=claude-opus-5-5
LABELS=$'needs-sol\nunreviewed'
run_case "domain first: Anthropic build owes Sol and passes" 0 "$DEFER_BODY" "README.md"
BUILDER=gpt-6.1-sol
LABELS=needs-sol
DEFER_EPOCH=""
run_case "domain first: Sol-built normal Sol-owed mode remains refused" 1 "Review checkpoint
  head: $HEAD

Code review: no findings
Security review: run against $HEAD, no findings
Sol-owed: stage1/SOL-OWED.md $OTHER..$HEAD" "scripts/review-evidence-check.mjs"

# Exercise the unchanged CI adapter for both events, including its live PR
# body/labels read. Synthetic Git objects live only in a disposable fixture.
if CHECKER_PATH="$CHECKER" REPO_ROOT="$REPO_ROOT" node --input-type=module <<'JS'
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
const workflow = parse(readFileSync(join(process.env.REPO_ROOT, '.github/workflows/review-evidence.yml'), 'utf8'));
const step = workflow.jobs['review-evidence'].steps.find((s) => s.name === 'The review must cover the head being merged');
if (step?.env?.OPS_INTERNAL_STAGE1_REVIEW_DEFERRAL !== '${{ vars.OPS_INTERNAL_STAGE1_REVIEW_DEFERRAL }}') {
  throw new Error('The workflow must read the trusted repository variable.');
}
console.log('  PASS  domain first workflow: trusted repository variable only');
const dir = mkdtempSync(join(tmpdir(), 'domain-first-route-'));
const env = { ...process.env, GIT_AUTHOR_NAME: 'Fixture', GIT_AUTHOR_EMAIL: 'fixture@example.test',
  GIT_COMMITTER_NAME: 'Fixture', GIT_COMMITTER_EMAIL: 'fixture@example.test' };
const git = (...args) => execFileSync('git', args, { cwd: dir, env, encoding: 'utf8' }).trim();
try {
  git('init', '--quiet');
  const tree = git('write-tree');
  const base = git('commit-tree', tree, '-m', 'Fixture base');
  const head = git('commit-tree', tree, '-p', base, '-m', 'Fixture Sol build\n\nAgent-model: gpt-6.1-sol');
  const group = git('commit-tree', tree, '-p', base, '-p', head, '-m', 'Merge pull request #1 from fixture/work');
  git('update-ref', 'refs/heads/main', base);
  mkdirSync(join(dir, 'pr-1'));
  const eventPath = join(dir, 'event.json');
  const pullPath = join(dir, 'pr-1', 'pull.json');
  const body = `Review checkpoint\n  head: ${head}\n\nReview deferral: DOMAINFIRST20261008 internal-stage1 ${base}..${head} stage1/SOL-OWED.md`;
  const rangeHead = git('commit-tree', tree, '-p', base, '-m', 'Fixture build\n\nAgent-model: claude-opus-5-5');
  const rangeGroup = git('commit-tree', tree, '-p', base, '-p', rangeHead, '-m', 'Merge pull request #1 from fixture/work');
  const rangeFailures = [];
  const rangeCase = (name, payload, judgedHead, from, labels = ['needs-sol'], value = 'Ticket: none', epoch = 'DOMAINFIRST20261008', expected = 0, now) => {
    writeFileSync(eventPath, JSON.stringify(payload));
    writeFileSync(pullPath, JSON.stringify({ number: 1, state: 'open', head: { sha: judgedHead },
      base: { ref: 'main' }, body: value, labels: labels.map((name) => ({ name })) }));
    const clockTime = now ?? '2026-10-14T00:00:00Z';
    const clock = ['--import', `data:text/javascript,${encodeURIComponent(
      `const RealDate = Date; globalThis.Date = class extends RealDate {
        constructor(...args) { super(...(args.length ? args : ['${clockTime}'])); }
        static now() { return RealDate.parse('${clockTime}'); }
      };`)}`];
    const run = spawnSync(process.execPath, [join(process.env.REPO_ROOT, 'scripts/merge-group.mjs'),
      'each', '--pulls', dir, process.execPath, ...clock, process.env.CHECKER_PATH], {
      cwd: dir, encoding: 'utf8', env: { ...env, GITHUB_EVENT_NAME: name, GITHUB_EVENT_PATH: eventPath,
        GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'remote.origin.url', GIT_CONFIG_VALUE_0: dir,
        OPS_INTERNAL_STAGE1_REVIEW_DEFERRAL: epoch },
    });
    const output = `${run.stdout ?? ''}${run.stderr ?? ''}`;
    if (run.status !== expected || (expected === 0 && !output.includes(
      value.includes('Review deferral:') ? 'REVIEW DEFERRED INTERNAL STAGE1' : `review-evidence: range ${from}..${judgedHead}`))) {
      rangeFailures.push(`range without pasted evidence/${name}/${judgedHead}: expected ${expected}, got ${run.status}\n${output}`);
      return;
    }
    console.log(`  PASS  range without pasted evidence: ${name}/${judgedHead}/${expected}`);
  };
  rangeCase('pull_request', { pull_request: { number: 1, head: { sha: rangeHead }, base: { sha: base, ref: 'main' } } }, rangeHead, base);
  rangeCase('merge_group', { merge_group: { head_sha: rangeGroup, base_ref: 'refs/heads/main',
    head_ref: `refs/heads/gh-readonly-queue/main/pr-1-${rangeHead}` } }, rangeHead, base);
  const events = {
    pull_request: { pull_request: { number: 1, head: { sha: head }, base: { sha: base, ref: 'main' } } },
    merge_group: { merge_group: { head_sha: group, base_ref: 'refs/heads/main',
      head_ref: `refs/heads/gh-readonly-queue/main/pr-1-${head}` } },
  };
  const variants = [
    ['valid', body, ['needs-second-model', 'unreviewed'], 'DOMAINFIRST20261008', 0],
    ['absent epoch', body, ['needs-second-model', 'unreviewed'], '', 1],
    ['wrong epoch', body, ['needs-second-model', 'unreviewed'], 'wrong', 1],
    ['missing label', body, ['unreviewed'], 'DOMAINFIRST20261008', 1],
    ['stale range', body.replace(`${base}..${head}`, `${base}..${base}`), ['needs-second-model', 'unreviewed'], 'DOMAINFIRST20261008', 1],
    ['contradiction', `${body}\n\nVerdict: approve`, ['needs-second-model', 'unreviewed'], 'DOMAINFIRST20261008', 1],
  ];
  const route = (scenario, events, variants) => {
  for (const [name, payload] of Object.entries(events)) {
    writeFileSync(eventPath, JSON.stringify(payload));
    for (const [label, value, labels, epoch, expected] of variants) {
      writeFileSync(pullPath, JSON.stringify({ number: 1, state: 'open', head: { sha: head },
        base: { ref: 'main' }, body: value, labels: labels.map((name) => ({ name })) }));
      const run = spawnSync(process.execPath, [join(process.env.REPO_ROOT, 'scripts/merge-group.mjs'),
        'each', '--pulls', dir, process.execPath,
        '--import', 'data:text/javascript,Date.now=()=>Date.parse("2026-10-14T00:00:00Z")', process.env.CHECKER_PATH], {
        cwd: dir, encoding: 'utf8', env: { ...env, GITHUB_EVENT_NAME: name, GITHUB_EVENT_PATH: eventPath,
          // Supply a local origin for the adapter's unchanged fetch without repository config.
          GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'remote.origin.url', GIT_CONFIG_VALUE_0: dir,
          OPS_INTERNAL_STAGE1_REVIEW_DEFERRAL: epoch, CHANGED_FILES: 'scripts/review-evidence-check.mjs' },
      });
      const output = `${run.stdout ?? ''}${run.stderr ?? ''}`;
      if (run.status !== expected || (expected === 0 && !output.includes('REVIEW DEFERRED INTERNAL STAGE1'))) {
        throw new Error(`${scenario}${name}/${label}: expected ${expected}, got ${run.status}\n${output}`);
      }
      console.log(`  PASS  domain first adapter: ${scenario}${name}/${label}`);
    }
  }
  };
  route('', events, variants);
  // Owner, 11 October: main moves after the pull request forks. The marker may
  // name the merge base of main and the head, or main's tip; nothing else.
  const moved = git('commit-tree', tree, '-p', base, '-m', 'Another pull request lands');
  const stray = git('commit-tree', tree, '-p', base, '-m', 'Not on main');
  const movedGroup = git('commit-tree', tree, '-p', moved, '-p', head, '-m', 'Merge pull request #1 from fixture/work');
  git('update-ref', 'refs/heads/main', moved);
  const movedRangeGroup = git('commit-tree', tree, '-p', moved, '-p', rangeHead, '-m', 'Merge pull request #1 from fixture/work');
  const movedRangeEvents = {
    pull_request: { pull_request: { number: 1, head: { sha: rangeHead }, base: { sha: moved, ref: 'main' } } },
    merge_group: { merge_group: { head_sha: movedRangeGroup, base_ref: 'refs/heads/main',
      head_ref: `refs/heads/gh-readonly-queue/main/pr-1-${rangeHead}` } },
  };
  for (const [name, payload] of Object.entries(movedRangeEvents)) {
    rangeCase(name, payload, rangeHead, base);
    rangeCase(name, payload, rangeHead, base, [], 'Ticket: none', 'DOMAINFIRST20261008', 1);
    rangeCase(name, payload, rangeHead, base, ['needs-sol'], 'Ticket: none', '', 1);
    rangeCase(name, payload, rangeHead, base, ['needs-sol'], 'Ticket: none', 'wrong', 1);
    rangeCase(name, payload, rangeHead, base, ['needs-second-model'], 'Ticket: none', 'DOMAINFIRST20261008', 1);
    rangeCase(name, payload, rangeHead, base, ['needs-sol'], 'Ticket: none\n\nCode review: no findings', 'DOMAINFIRST20261008', 1);
    const legacy = `Review checkpoint\n  head: ${rangeHead}\n\nReview deferral: DOMAINFIRST20261008 internal-stage1 ${base}..${rangeHead} stage1/SOL-OWED.md`;
    for (const labels of [['needs-sol', 'unreviewed'], ['needs-second-model', 'unreviewed']]) {
      rangeCase(name, payload, rangeHead, base, labels, legacy, 'DOMAINFIRST20261008', 0, '2026-10-31T23:59:59.999Z');
      rangeCase(name, payload, rangeHead, base, labels, legacy, 'DOMAINFIRST20261008', 1, '2026-11-01T00:00:00Z');
      rangeCase(name, payload, rangeHead, base, labels, legacy, 'DOMAINFIRST20261008', 1, '2026-11-01T00:00:00.001Z');
      rangeCase(name, payload, rangeHead, base, labels, legacy, 'DOMAINFIRST20261008', 1, '2099-12-31T23:59:59Z');
    }
    rangeCase(name, payload, rangeHead, base, ['needs-sol'], 'Ticket: none', 'DOMAINFIRST20261008', 0, '2026-11-01T00:00:00Z');
    rangeCase(name, payload, rangeHead, base, ['needs-sol'], 'Ticket: none', 'DOMAINFIRST20261008', 0, '2099-12-31T23:59:59Z');
  }
  const rebased = git('commit-tree', tree, '-p', moved, '-m', 'Fixture rebased build\n\nAgent-model: gpt-6.1-sol');
  const rebasedGroup = git('commit-tree', tree, '-p', moved, '-p', rebased, '-m', 'Merge pull request #1 from fixture/work');
  const unchangedBody = `Ticket: none\n\nReview checkpoint\n  head: ${rangeHead}`;
  rangeCase('pull_request', { pull_request: { number: 1, head: { sha: rebased }, base: { sha: moved, ref: 'main' } } }, rebased, moved, ['needs-sol'], unchangedBody);
  rangeCase('merge_group', { merge_group: { head_sha: rebasedGroup, base_ref: 'refs/heads/main',
    head_ref: `refs/heads/gh-readonly-queue/main/pr-1-${rebased}` } }, rebased, moved, ['needs-sol'], unchangedBody);
  const currentBody = `Ticket: none\n\nReviewer: Gemini\nModel: gemini-3.1-pro\nHead SHA: ${rebased}\nVerdict: approve\n\nCode review: no findings\nSecurity review: not required: no sensitive paths changed`;
  const currentEvents = {
    pull_request: { pull_request: { number: 1, head: { sha: rebased }, base: { sha: moved, ref: 'main' } } },
    merge_group: { merge_group: { head_sha: rebasedGroup, base_ref: 'refs/heads/main',
      head_ref: `refs/heads/gh-readonly-queue/main/pr-1-${rebased}` } },
  };
  for (const [name, payload] of Object.entries(currentEvents)) {
    // A complete current verdict works with or without a pasted checkpoint.
    rangeCase(name, payload, rebased, moved, ['needs-sol'], `${currentBody}\n\nReview checkpoint\n  head: ${rebased}`);
    rangeCase(name, payload, rebased, moved, ['needs-sol'], currentBody);
    for (const invalid of [
      currentBody.replace(`Head SHA: ${rebased}`, `Head SHA: ${rangeHead}`),
      currentBody.replace('Verdict: approve', 'Verdict: changes requested'),
      currentBody.replace('Model: gemini-3.1-pro', 'Model: gpt-6.1-sol'),
      currentBody.replace('Model: gemini-3.1-pro\n', ''),
      currentBody.replace('Code review: no findings', 'Code review: pending'),
      currentBody.replace('Security review: not required: no sensitive paths changed', 'Security review: pending'),
    ]) {
      rangeCase(name, payload, rebased, moved, ['needs-sol'], invalid, 'DOMAINFIRST20261008', 1);
    }
    rangeCase(name, payload, rebased, moved, ['needs-sol'], currentBody, '', 1);
  }
  const unrelated = git('commit-tree', tree, '-m', 'Unrelated base');
  rangeCase('pull_request', { pull_request: { number: 1, head: { sha: rangeHead }, base: { sha: unrelated, ref: 'main' } } }, rangeHead, unrelated, ['needs-sol'], 'Ticket: none', 'DOMAINFIRST20261008', 1);
  const ok = ['needs-second-model', 'unreviewed'];
  const range = (from) => body.replace(`${base}..${head}`, `${from}..${head}`);
  route('main moved/', {
    pull_request: { pull_request: { number: 1, head: { sha: head }, base: { sha: moved, ref: 'main' } } },
    merge_group: { merge_group: { head_sha: movedGroup, base_ref: 'refs/heads/main',
      head_ref: `refs/heads/gh-readonly-queue/main/pr-1-${head}` } },
  }, [
    ['merge base', body, ok, 'DOMAINFIRST20261008', 0],
    ['main tip', range(moved), ok, 'DOMAINFIRST20261008', 0],
    ['commit off main', range(stray), ok, 'DOMAINFIRST20261008', 1],
    ['head itself', range(head), ok, 'DOMAINFIRST20261008', 1],
    ['merge base, absent epoch', body, ok, '', 1],
  ]);
  if (rangeFailures.length > 0) throw new Error(rangeFailures.join('\n'));
} finally {
  rmSync(dir, { recursive: true, force: true });
}
JS
then pass "domain first: real PR and merge-group adapter routes agree";
else fail "domain first: real PR and merge-group adapter routes agree" "adapter fixture failed"; fi

echo
echo "review evidence cases: $PASSED passed, $FAILED failed"
[ "$FAILED" -eq 0 ]
