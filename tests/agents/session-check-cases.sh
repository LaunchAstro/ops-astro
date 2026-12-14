#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# The session check's reading of a global instruction file.
#
# Round five: the pass three check rejected any global file that mentioned
# the other project at all, including a correctly scoped one. That is the
# wrong test. What matters is not whether a file mentions foreign
# instructions, but whether it applies them *here*.
#
# Each case writes a temporary fake global file and points the check at it.
# Nothing in a home directory is read or written.
#
# Usage: tests/agents/session-check-cases.sh [path-to-check]

set -uo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
CHECK="${1:-$REPO_ROOT/scripts/agent-session-check.sh}"

PASSED=0
FAILED=0
pass() { printf '  PASS  %s\n' "$1"; PASSED=$((PASSED + 1)); }
fail() { printf '  FAIL  %s\n' "$1"; printf '        %s\n' "$2"; FAILED=$((FAILED + 1)); }

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

# verdict <file-or-empty> -> the line the check prints about the global file
verdict() {
  local file="$1"
  ( cd "$REPO_ROOT" && HUB_CODEX_GLOBAL="$file" bash "$CHECK" 2>&1 | grep -iE 'codex global|global instruction' | head -1 )
}

# expect <label> <file> <ok|fail>
expect() {
  local label="$1" file="$2" want="$3" line
  line="$(verdict "$file")"
  if [ "$want" = "ok" ]; then
    if printf '%s' "$line" | grep -q 'PROBLEM'; then
      fail "$label" "the check rejected it: $line"
    elif [ -z "$line" ]; then
      fail "$label" "the check said nothing about the global file"
    else
      pass "$label"
    fi
  else
    if printf '%s' "$line" | grep -q 'PROBLEM'; then
      pass "$label"
    else
      fail "$label" "the check accepted it: ${line:-<nothing printed>}"
    fi
  fi
}

echo "session check cases, against $CHECK"
echo

# 1. No global file at all.
expect "no global instruction file is fine" "$TMP/absent.md" ok

# 2. The unconditional load. This is what the machine had before 7 September.
cat > "$TMP/unconditional.md" <<'EOF'
Load local operating context from:
`~/fixture-workspace/Skills & Automations/System Prompt/Fixture Pre-Prompt.md`
EOF
expect "an unconditional foreign load is refused" "$TMP/unconditional.md" fail

# 3. A scoped load that does not name this repository. This is the shape of
#    the file on this laptop after Nathan scoped it.
cat > "$TMP/scoped-elsewhere.md" <<'EOF'
Scope rule. If, and only if, the current working directory is inside one of
these folders:
- ~/fixture-workspace
- ~/projects/elsewhere, or any ~/projects/elsewhere-wt-* worktree
then load the local operating context from the Fixture Pre-Prompt.

In every other directory this file imposes nothing.
EOF
expect "a scoped load that excludes this repository is accepted" "$TMP/scoped-elsewhere.md" ok

# 4. A scope that reaches this repository. Conditional, and the condition is
#    true here, which is the case that must still fail.
cat > "$TMP/scoped-here.md" <<EOF
Scope rule. If, and only if, the current working directory is inside one of
these folders:
- ~/fixture-workspace
- "$REPO_ROOT"
then load the local operating context from the Fixture Pre-Prompt.

In every other directory this file imposes nothing.
EOF
expect "a scope that names this repository is refused" "$TMP/scoped-here.md" fail

# 5. A scope whose glob reaches this repository.
cat > "$TMP/scoped-glob.md" <<EOF
Scope rule. Only when the working directory is inside "$REPO_ROOT*"
should you load the Fixture Pre-Prompt. In every other directory this file
imposes nothing.
EOF
expect "a scope whose glob covers this repository is refused" "$TMP/scoped-glob.md" fail

# 6. Words about scoping with no folders named is not a scope.
cat > "$TMP/vague.md" <<'EOF'
Only when it is relevant, load the local operating context from the Fixture
Pre-Prompt. Use your judgement.
EOF
expect "a scope that names no folders is refused" "$TMP/vague.md" fail

# 7. A global file that has nothing to do with another project.
cat > "$TMP/harmless.md" <<'EOF'
Prefer ripgrep over grep. Keep replies short.
EOF
expect "a global file with no foreign load is fine" "$TMP/harmless.md" ok

# Work locations are not load conditions. Keep the load's own directory scope.
cat > "$TMP/location-elsewhere.md" <<EOF
Only when the working directory is inside ~/fixture-workspace,
load the Fixture Pre-Prompt.

## Where work goes
New agent work goes in "$REPO_ROOT".
EOF
expect "personal work paths do not broaden a foreign load" "$TMP/location-elsewhere.md" ok

cat > "$TMP/personal-paths.md" <<EOF
Edit the System Prompt file only in ~/fixture-workspace.
New agent work goes in "$REPO_ROOT".
EOF
expect "a system prompt mention and work paths are not a load" "$TMP/personal-paths.md" ok

cat > "$TMP/task-boot.md" <<EOF
## Start-up
- **Task agent** (\`AGENT_TASK=1\` is set, or another agent launched you with a brief): the brief is your whole boot. Load only what it names. Finish with close-out.
- **Otherwise** (a chat with the owner, a director or an orchestrator): follow the Fixture pre-prompt, \`~/fixture-workspace/Fixture Pre-Prompt.md\`.

## Where work goes
New agent work goes in "$REPO_ROOT".
EOF
AGENT_TASK=1 expect "a task-only boot excludes the otherwise load for a task" "$TMP/task-boot.md" ok
AGENT_TASK=0 expect "an active otherwise load is still refused" "$TMP/task-boot.md" fail

cat > "$TMP/unrelated-condition.md" <<EOF
Only when the working directory is inside ~/fixture-workspace, keep replies short.

Load the Fixture Pre-Prompt from ~/fixture-workspace.
EOF
expect "an unrelated condition cannot scope an unconditional load" "$TMP/unrelated-condition.md" fail

cat > "$TMP/two-loads.md" <<EOF
Only when the working directory is inside ~/fixture-workspace, load the Fixture Pre-Prompt.

Load the Other Pre-Prompt unconditionally.
EOF
expect "every load is checked even after an excluded load" "$TMP/two-loads.md" fail

cat > "$TMP/edit-prompt.md" <<'EOF'
Before editing the pre-prompt, follow `~/skills/adding-a-rule/SKILL.md`. Changes to the pre-prompt need approval.
EOF
expect "a skill instruction about editing a prompt is not a boot load" "$TMP/edit-prompt.md" ok

# A task branch never exempts an independent unconditional load.
cat "$TMP/task-boot.md" > "$TMP/task-plus-load.md"
printf '\nLoad the Other Pre-Prompt.\n' >> "$TMP/task-plus-load.md"
AGENT_TASK=1 expect "a task-only boot does not exempt another load" "$TMP/task-plus-load.md" fail

cat > "$TMP/extra-predicate.md" <<EOF
Only when the working directory is inside ~/fixture-workspace, load the Fixture Pre-Prompt unless the directory is elsewhere.
EOF
expect "a second predicate needs inspection" "$TMP/extra-predicate.md" fail

cat > "$TMP/quoted-space.md" <<EOF
Only when the working directory is inside "$REPO_ROOT/a space/..", load the Fixture Pre-Prompt.
EOF
expect "quoted paths with spaces and dot segments resolve before matching" "$TMP/quoted-space.md" fail

cat > "$TMP/root-scope.md" <<'EOF'
Only when the working directory is inside /, load the Fixture Pre-Prompt.
EOF
expect "a root directory condition applies everywhere" "$TMP/root-scope.md" fail

cat > "$TMP/unknown-context.md" <<'EOF'
Only when the working directory is inside ~/fixture-workspace or *, load the Fixture Pre-Prompt.
EOF
expect "an unsupported scope cannot silently exclude this repository" "$TMP/unknown-context.md" fail

# Unclear prose is an inspection requirement, not a proven match or a pass.
line="$(verdict "$TMP/vague.md")"
if printf '%s' "$line" | grep -qi 'PROBLEM.*needs inspection'; then
  pass "an unclear load condition explicitly needs inspection"
else
  fail "an unclear load condition explicitly needs inspection" "$line"
fi

# Direct parser cases also exercise macOS's stock Python, independently of
# the project-memory check (which uses Python 3.11's tomllib).
for verb in Apply Use Boot Start Open Import Source Gets Obey; do
  printf '%s the Fixture Pre-Prompt in every session.\n' "$verb" > "$TMP/unknown-$verb.md"
done
cat > "$TMP/mixed-unknown.md" <<'EOF'
Only when the working directory is inside ~/fixture-workspace, load the Fixture Pre-Prompt. Obey the Other Pre-Prompt in every session.
EOF
cat > "$TMP/edit-and-unknown.md" <<'EOF'
Edit the System Prompt file only in ~/fixture-workspace. Apply the Other Pre-Prompt in every session.
EOF
cat > "$TMP/edit-path.md" <<'EOF'
Edit it only in the vault: `Skills & Automations/System Prompt/Global Instructions.md`.
Changes to this file, the pre-prompt or memory are proposals to the owner; edit them only after approval.
EOF
cat > "$TMP/edit-rules.md" <<'EOF'
## Rules and memory
Before adding a rule or a memory anywhere (memory, an `AGENTS.md`, this file or the pre-prompt), follow `~/skills/adding-a-rule/SKILL.md`.
Changes to this file, the pre-prompt or memory are proposals to the owner; edit them only after approval.
EOF
for interpreter in python3 /usr/bin/python3; do
  for fixture in harmless scoped-elsewhere personal-paths edit-prompt edit-path edit-rules; do
    output="$("$interpreter" "$REPO_ROOT/scripts/global-load-check.py" "$TMP/$fixture.md" "$REPO_ROOT" 2>&1)"
    status=$?
    if [ "$status" -eq 0 ] && printf '%s' "$output" | grep -q 'no applicable foreign load'; then
      pass "$interpreter accepts $fixture without a foreign boot load"
    else
      fail "$interpreter accepts $fixture without a foreign boot load" "$output"
    fi
  done
  for fixture in unknown-Apply unknown-Use unknown-Boot unknown-Start unknown-Open unknown-Import unknown-Source unknown-Gets unknown-Obey mixed-unknown edit-and-unknown; do
    output="$("$interpreter" "$REPO_ROOT/scripts/global-load-check.py" "$TMP/$fixture.md" "$REPO_ROOT" 2>&1)"
    status=$?
    if [ "$status" -eq 1 ] && printf '%s' "$output" | grep -q 'needs inspection'; then
      pass "$interpreter requires inspection for $fixture"
    else
      fail "$interpreter requires inspection for $fixture" "exit=$status $output"
    fi
  done
done

# Project policy detection is independent of the user's global defaults.
cat > "$TMP/memory-off.toml" <<'EOF'
[features]
memories = false
[memories]
generate_memories = false
use_memories = false
EOF
cat > "$TMP/memory-on.toml" <<'EOF'
[features]
memories = false
[memories]
generate_memories = true
use_memories = false
EOF
cat > "$TMP/memory-malformed.toml" <<'EOF'
[features]
memories = false
memories = true
EOF
for candidate_policy in memory-off memory-on memory-malformed absent; do
  output="$(HUB_CODEX_GLOBAL="$TMP/harmless.md" HUB_CODEX_PROJECT="$TMP/$candidate_policy.toml" bash "$CHECK" 2>&1)"
  policy_line="$(printf '%s\n' "$output" | grep 'codex project policy')"
  if [ "$candidate_policy" = "memory-off" ]; then
    if printf '%s' "$policy_line" | grep -q 'PROBLEM'; then fail "valid project memory-off policy" "the policy was rejected"; else pass "valid project memory-off policy"; fi
  else
    if printf '%s' "$policy_line" | grep -q 'PROBLEM'; then pass "invalid or missing project policy is refused"; else fail "invalid or missing project policy is refused" "the policy was accepted"; fi
  fi
  if printf '%s\n' "$output" | grep -q 'codex effective state: UNVERIFIED'; then
    pass "effective running-session state stays unverified"
  else
    fail "effective running-session state stays unverified" "the evidence boundary was not reported"
  fi
done

# A standing Claude user file is expected on this team's seats. The check
# notes it and keeps the instruction to read it, but does not refuse.
mkdir -p "$TMP/claude-seat"
printf 'Keep replies short.\n' > "$TMP/claude-seat/CLAUDE.md"
output="$( cd "$REPO_ROOT" && CLAUDE_CONFIG_DIR="$TMP/claude-seat" HUB_CODEX_GLOBAL="$TMP/harmless.md" bash "$CHECK" 2>&1 )"
if printf '%s\n' "$output" | grep -q 'PROBLEM.*claude-seat/CLAUDE.md'; then
  fail "a standing Claude user file is a note, not a refusal" "the check refused it"
elif printf '%s\n' "$output" | grep -q 'note .*claude-seat/CLAUDE.md applies to every session in this seat. Read it before'; then
  pass "a standing Claude user file is a note, not a refusal"
else
  fail "a standing Claude user file is a note, not a refusal" "the check did not report the file and the instruction to read it"
fi

# The answer key reads the seven questions where they now live, CONTRIBUTING.md.
if ( cd "$REPO_ROOT" && bash "$CHECK" --expect ) | grep 'How many merge questions' | grep -q ' seven$'; then
  pass "the answer key says there are seven merge questions"
else
  fail "the answer key says there are seven merge questions" "it did not answer seven"
fi

# .codex/skills must resolve to .claude/skills itself, not merely be a link.
CHECKOUT="$TMP/checkout"
git clone -q --shared "$REPO_ROOT" "$CHECKOUT"
# The check reads the repository it sits in, so the clone runs its own copy.
cp "$CHECK" "$CHECKOUT/scripts/agent-session-check.sh"
cp "$REPO_ROOT/scripts/global-load-check.py" "$CHECKOUT/scripts/global-load-check.py"
for link in dangling elsewhere same; do
  rm -f "$CHECKOUT/.codex/skills"
  case "$link" in
    dangling) ln -s ../.claude/no-such-skills "$CHECKOUT/.codex/skills" ;;
    elsewhere) mkdir -p "$TMP/other-skills" && ln -s "$TMP/other-skills" "$CHECKOUT/.codex/skills" ;;
    same) ln -s ../.claude/skills "$CHECKOUT/.codex/skills" ;;
  esac
  output="$(HUB_CODEX_GLOBAL="$TMP/harmless.md" bash "$CHECKOUT/scripts/agent-session-check.sh" 2>&1)"
  if printf '%s\n' "$output" | grep -q 'PROBLEM.*\.codex/skills'; then refused=yes; else refused=no; fi
  if { [ "$link" = same ] && [ "$refused" = no ]; } || { [ "$link" != same ] && [ "$refused" = yes ]; }; then
    pass ".codex/skills ($link) is judged by where it resolves"
  else
    fail ".codex/skills ($link) is judged by where it resolves" "refused=$refused"
  fi
done

echo
echo "session check cases: $PASSED passed, $FAILED failed"
[ "$FAILED" -eq 0 ]
