# The contamination gate

This foundation is intended for public release. The gate checks for known
private-content patterns before publication. It reduces accidental disclosure;
its limits are listed below.

## What it reads, and when

The scan target changes with the operation. A clean working tree does not
establish that the index or outgoing history is clean.

| When        | What is read                                                        | Why that and not something else                                                                                      |
| ----------- | ------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Pre-commit  | The **staged blobs**, out of the index                              | Stage bad content, clean the working copy without staging the cleanup, and a working-tree scanner reports clean      |
| Pre-push    | **Every blob in every outgoing commit**, both sides of every change | A file added and later deleted still sits in history, and once pushed it is public for good                          |
| `pnpm gate` | Every tracked file in the working tree                              | The cheap continuous check. Not sufficient alone, which is why the two above exist                                   |
| CI          | The outgoing range on a pull request, and the tracked tree          | Public continuous integration runs after a push, so it cannot undo a disclosure. It is the backstop, never the guard |

At pre-push the scanners come from each pushed commit, not from the checkout
the push starts in: the hook exports that commit's `scripts/` and
`tests/gate/` and runs them over that ref's range, with `HUB_GATE_REPO`
naming the repository to read. The hook sets `GIT_NO_REPLACE_OBJECTS`, so neither the export nor the scanners read a local replacement for what the push sends. A stale checkout cannot refuse a clean push or
pass what the pushed rules refuse, and a branch that changes a scanner is
judged by its own version.

A normal pinned push to `origin` scans `origin/main..TIP` for each pushed ref.
The hook resolves main once before scanning, so a fetch in another worktree
cannot move that boundary during the push. Every branch commit is checked
again on an update or force-push, regardless of earlier receipts. Missing main
refuses the push with a fetch instruction, and shallow history is refused.
The first publication of main itself has no baseline and scans its whole
history. Deletions scan nothing. Public content skips only exact blob/path
pairs from the pinned main tree; renamed paths and changed bytes are checked.
An older pushed public scanner receives the explicit range and checks its
complete commit trees. Scanner overrides and unpinned environments retain the
conservative checks below.

The nightly main run calls `scripts/gate/full-history.sh REPO COMMIT STEP`,
once with `content` and once with `secrets` (Gitleaks); without STEP both run.
It scans all reachable history with the hash/shape, public-content and literal
checks, path-free lockfile scans and Gitleaks history detection. It neither
reads nor writes scan receipts. Missing private terms fail the stage. Detailed
findings stay in the runner's local history log; the issue contains a fixed
failure message. These nightly checks cover main's older history, which normal
origin pushes no longer rescan.

For other destinations and `pass-main.sh` maintenance, a later push of a branch scans what the remote said it did not hold. A
branch's first push scans every commit this machine's gate has not already
passed. Nothing local proves what a receiver holds (a remote-tracking ref can
be stale, and a rewritten URL or SSH command can reach another receiver), so
the record is of scans, not of remotes: `gate-passed` in the repository's
common Git directory, shared by every worktree and never fetched or pushed.
Each line is a commit and the fingerprint of what judged the secret and literal scans: the pushed
commit's scanners and canaries, the hook, the checkout's gitleaks rules and
ignore file, the paths and versions of the tools that run the scans, the
`PATH` that finds every helper they call, and the private list and receipt. Only a pinned push narrows its range or adds to the
record: no scanner override, no interpreter or Git start-up setting in the
environment (`PYTHONPATH`, `NODE_OPTIONS`, `GIT_CONFIG_*` and the like), and a
`.gitleaks.toml` that extends no other file, read by a TOML parser with keys
matched as gitleaks matches them (any case, dots split), so no spelling of an
extend path passes; a file the parser refuses is not pinned. Any other push
scans everything reachable and records nothing. The hook adds a first push's commit only after
every scan of it passes, and only if the fingerprint, read again then, is
unchanged: a rule edited while the scans ran records nothing. A listed commit counts only under the fingerprint the
new push would be judged by, and only if the pushed commit reaches it, so
weaker scanners or a changed rule never vouch for history; a change of rules
costs one full scan. A missing, unreadable, symlinked or malformed record
means the full scan, as does a fresh clone. The hook reads no local grafts or
replacements. The machine's own interpreters and their site files are
trusted as the hook itself is. The range stays one
`BASE..HEAD`, so scanners in a commit from before this rule still read it.

On that conservative path, the public-content check selects commits not reachable from `origin/main` or
from this machine's matching public receipts. It skips only exact blob/path
pairs already in those baseline trees. Changed bytes, renamed paths and old
versions reintroduced by a new commit are still checked, including content
added and later deleted. Commit metadata is checked for every selected commit.
This policy accepts the existing public main as its baseline, independently
of the secret and literal scans, which keep their ranges above.

Public receipts live in `gate-public-passed` in the common Git directory.
Their fingerprint includes the scan fingerprint above and the exact main
commit. A receipt is appended only after all hook scans pass, with the same
inputs and main still in place. A new clone with no public receipt starts from
main. An unreadable, symlinked or malformed receipt, missing main, or a failed
Git read falls back to all history reachable from the pushed commit. A moved
main or changed scan rules cannot reuse an earlier public receipt. Unpinned
pushes and manual hook runs retain the original public-content range checks.
The hook uses branch selection only when the pushed scanner's
`--supports-branch` probe declares `branch-v1`. Older scanners receive the
full tip through their existing `--range` interface and create no public
branch receipt.

The JavaScript public-content history reader runs each Git read under a
supervisor with a 30-second deadline and a 64 MiB combined stdout/stderr limit.
`HISTORY_GIT_TIMEOUT_MS` accepts whole milliseconds from 1 to 600000;
`HISTORY_GIT_MAX_BYTES` accepts whole bytes from 1 to 67108864. An unset value
uses its default. Empty, malformed, zero, negative or larger values refuse the
scan. Deadline and output-limit failures identify only a fixed Git operation,
kill that read's owned process group, and refuse publication, including when
Git has exited but a descendant retains its output pipes. They never fall back
to a successful scan or write a receipt. Ordinary unavailable legacy baseline
state still falls back to scanning full history as described above.

These limits cover reads through `scripts/history-objects.mjs`, including its
branch and pinned-baseline reads. They do not bound the hook's shell Git calls,
index/candidate reads or other scanners. Killing the supervisor with SIGKILL
cannot run its cleanup; a descendant that creates a separate session is outside
its process group. The supervisor keeps its deadline if its caller exits.

These rules apply to all four:

- **Path rules run first, on every path, with no exclusions.** A directory the
  content scan skips must never become a place to hide a denied path.
- **There is no path the gate declines to read.** `git add -f node_modules/x`
  was a way past the content scan; a file only reaches the index because
  somebody put it there. Directory skipping belongs to filesystem walking, in
  `--path` mode, and nowhere else.
- **Exemptions are of bytes, not names.** Four files exist to contain what the
  gate looks for. Exempting them by path exempted whatever anyone later put
  in them, so `scripts/gate/approved-exemptions.sha256` holds the sha256 of
  every approved version of each, and anything else at those paths is scanned
  like any other file. Changing a fixture is two deliberate edits.
- **A merge is compared against each parent.** `git diff-tree` prints nothing
  for a merge commit unless asked, so a value invented while resolving a
  conflict appeared in no diff and sailed into the history.
- **It fails closed.** Anything the gate cannot read as UTF-8 text is a
  violation until someone pins its exact path and SHA256 in `binary-allowlist.txt` on
  purpose. A scanner that skips what it cannot parse is not a scanner.

## Two layers, on purpose

**The committed layer is blind.** `denylist.sha256` holds SHA-256 hashes and
never the terms. It runs in public continuous integration, where publishing
the terms would defeat the entire exercise. Hashes are unsalted so the check
can run anywhere.

Be honest about what the six character minimum buys. It is **not** a guarantee
of confidentiality: anyone can hash candidate names and compare them against a
published list. It raises the cost of a dictionary run and nothing more. The
list holds only invented canaries today, so the question is still avoidable;
when real terms are added, that is the moment to weigh salting the list
against being able to check it in public.

**The shape rules ship in the clear**, in `shape-rules.txt`, because a shape
names no identifier. They catch the class a hashed list cannot: a hashed list
finds only what somebody thought to add, and the contamination audit of the
other codebase found a real-looking contact card that no term on any list
covered. Categories are `pii`, `provenance` and `infra`.

**The maintainer layer is literal.** A maintainer may supply an external
clear-text list through `HUB_GATE_TERMS`. Keep it outside the repository.
It drives `--literal` at pre-push. When the file is absent the script says so and exits 2. It never pretends to have run.
The pre-push hook refuses a push when that happens: its message names
`HUB_GATE_TERMS`, never the list or its path. Every machine that pushes needs
the list; `HUSKY=0` still skips every hook, deliberately.

Every Git read in the Python gate sweep has a 120-second limit. `HUB_GATE_GIT_TIMEOUT` sets
another finite, positive limit in seconds. A read that exceeds it stops the
sweep with exit 3 and names the Git operation. Its process group is stopped,
including helpers holding output pipes after Git exits. The push is refused.
The history and literal phases print commit and blob counts every 100 items
and at completion, so a large scan shows progress without disclosing content.

Cancelling the Python sweep with SIGTERM exits 143 and stops its current Git
process group, including helpers. Ctrl-C and read timeouts also clean up that
group. Cancellation never reports that scan as clean, so the hook refuses the
push without recording a receipt. SIGKILL cannot be caught: killing the sweep
with SIGKILL can leave its separate Git group running. A stronger guarantee
would need an owner or supervisor outside the killed sweep process.

A bare SHA in the hook's `scanning what this push would publish` line means
the full reachable history. A `BASE..HEAD` range means a matching local scan
receipt covers the earlier history. A different PATH or scanner version
requires a fresh scan. To prepare main's receipt, run
`sh scripts/gate/pass-main.sh` in the same shell environment used to push.
This scans through the normal hook and publishes nothing.

Neither layer is sufficient alone. Together with gitleaks over the full
history, and with the rule that no material is ever copied across by hand,
they are the belt and the braces.

## The modes

| Command                                    | What it does                                                  |
| ------------------------------------------ | ------------------------------------------------------------- |
| `pnpm gate:selftest`                       | Proves the gate still works. Runs first, always               |
| `pnpm gate:cases`                          | Runs the regression cases against throwaway repositories      |
| `pnpm gate`                                | Sweeps every tracked file                                     |
| `pnpm gate:range`                          | Sweeps every blob in every outgoing commit. The pre-push hook |
| `python3 scripts/gate/sweep.py --staged`   | Sweeps the staged blobs. The pre-commit hook                  |
| `python3 scripts/gate/sweep.py --path DIR` | Sweeps anything on disk, inside the repository or out         |
| `pnpm gate:literal`                        | The maintainer clear-text sweep. Exits 2 with no list         |

Exit codes: 0 clean, 1 contamination found, 2 the clear-text list is absent,
3 the gate is broken or the arguments are wrong. A bad argument is 3, not
argparse's usual 2, so a hook can never read a typo as a missing list.

**Evidence is sanitised.** A finding prints its category, its path and a short
fingerprint, never the matched text, because this output lands in continuous
integration logs and agent transcripts. `--reveal` prints the text and is for
a local terminal only.

## The self-test comes first

A blind gate that has quietly stopped working looks exactly like a clean
repository. So the self-test runs before the sweep, every time, in the hook
and in continuous integration. If it fails, the run fails and no sweep result
is to be believed.

It makes three assertions:

1. The canary is flagged, and the widest phrase it matches is at least four
   words, so a four word entry on the denylist cannot silently never match.
2. Every shape rule fires against `tests/gate/shape-canary.txt`.
3. A missing private list exits 2, never 0.

Both fixtures are synthetic. `tests/gate/canary.txt` holds an invented
business name; `tests/gate/shape-canary.txt` holds one made-up example of each
shape. Neither is ever a real value.

`pnpm gate:cases` goes further and builds throwaway repositories to prove the
gate against the cases it once missed: a staged blob that differs from the
working tree, a file added and then deleted, a denied path inside an excluded
directory, unreadable content, a four word phrase, and the shape rules firing
outside their fixture.

## Adding a term

On a maintainer machine, with the clear-text list open:

```sh
printf '%s' "the term" \
  | tr '[:upper:]' '[:lower:]' \
  | tr -c 'a-z0-9' ' ' \
  | tr -s ' ' \
  | sed 's/^ //; s/ $//' \
  | shasum -a 256
```

Put the hash in `denylist.sha256`, the clear text in the private list, and
never the other way round. Terms shorter than six characters go in the private
list only.

Phrases of up to six words match, so a multi-word business name can go on the
list whole. The first version capped phrases at three words, which meant a
four word entry could never match and the list quietly lied about its own
coverage. `pnpm gate:selftest` now fails if the widest matching phrase drops
below four words.

A new shape rule goes in `shape-rules.txt` as `category|regex|description`,
with one synthetic example added to `tests/gate/shape-canary.txt`. The
self-test fails if any rule has no example that fires.

## What it cannot do

- It cannot catch a term nobody thought to add, unless it has a shape.
- It cannot catch a paraphrase, a screenshot or a re-typed value.
- It cannot read a binary file. It fails on one instead of skipping it, which
  turns a blind spot into a decision somebody has to make in writing.
- It cannot undo a push. Continuous integration runs after publication, so the
  pre-push hook is the guard and CI is only the backstop.

So it is a net under a rule, not the rule itself. The rule is that no client
material is copied into this repository, ever, by anyone, for any reason.

## Historical synthetic collisions

This mechanism requires a recorded maintainer decision that the exact historical
fixture contains no client material and is either synthetic or ruled harmless by
the owner, such as a team member's first name. It cannot authorise client
material. Existing fix-forward review does not approve retained history.

The literal scanner defaults to refusal. An approved decision may commit one
receipt SHA-256, a full immutable historical anchor and a decision ID to
`literal-history-approvals.sha256`. The corresponding receipt stays outside every
Git repository and is supplied through `HUB_GATE_LITERAL_HISTORY_RECEIPT`.
Export it wherever `HUB_GATE_TERMS` is exported for hooks (for example the
Husky startup file); with the terms but no receipt, a first push refuses the
approved blobs.
The receipt includes a randomly generated 256-bit nonce, version 1, that exact
anchor and exact path/blob/full normalised-term SHA-256 tuples. Generate the nonce
on the maintainer machine. Never publish the receipt or a short-term hash. The
nonce prevents guessing a short private term from the public receipt commitment.

Only one approved receipt is supported, with at most two blobs for one path and
one normalised term. Every actual selected candidate tip must not contain either approved
blob. Approved selections require explicit commits or two-dot ranges, whose
endpoints resolve to commits. Implicit or ambiguous selections fail closed. A tuple applies only when every inspected occurrence commit is an ancestor of the
approved anchor. Later reuse of identical bytes, a new path, changed bytes or
another term still fails. Path rules, unreadable content refusal, hashed/shape
checks remain unchanged. Normal origin pushes check the outgoing range above; nightly checks retain full-history inspection. Invalid supplied
approval data exits 3. An absent receipt enables no exception. Diagnostics count
approved historical matches without printing the private receipt or term.

The single approved decision is recorded in `docs/current-decisions.md`.
The registry binds its exact salted receipt; the synthetic negative controls
cover reintroduction and changes outside that scope. If the historical material is private, keep publication held
and seek a separate maintainer remediation decision. This mechanism cannot undo
disclosure or justify a range/transport workaround.
