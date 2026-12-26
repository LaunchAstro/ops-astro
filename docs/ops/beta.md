# Beta release tools

Beta replays eligible changes already merged to main onto the currently served
live base. Review of an open pull request never makes it a candidate.
These tools prepare and publish releases; running a plan grants no release authority.

## Prepare

Copy `scripts/ops/beta-config.example.json` to an operator-owned private location.
Replace every placeholder. Do not put credentials in it. Set `BETA_CONFIG` to its
absolute path. There are no home-directory, round or environment target defaults.
Use a trusted clone with the required objects and a separately pinned payload.
Keep the clone, round, state and disposable work roots separate and free of symlinks.
The shared deployment lock's parent must already exist.

The installer must verify the named source commit and every executable dependency,
including the external heavy wrapper, gate and append-only event writer. The event
writer accepts `--root`, `--author`, `--event` and `--payload`. No factory import is
required. Configuration, payload, rules and seal directories must be operator-owned.
Source and configuration are trusted code: never accept either from a candidate PR.

`command_path` selects reviewed executables. Command arrays run without a shell.
The gate and each build command run under `heavy_argv` in a disposable worktree.
Arguments support `{worktree}`, `{base}` and `{output}`. Only the declared public
build flag enters the clean build environment. Provider commands receive only the
CLI sign-in environment and their configured project role.

## Inspect without building

```sh
bash scripts/ops/beta-build.sh plan --base FULL_BASE_SHA
python3 -I scripts/ops/beta-candidates.py /absolute/configured/clone FULL_BASE_SHA
```

Omit `--base` to read the live build stamp. The JSON plan captures full base/main
commits, rules digest, each first-parent merge and its inclusion/exclusion reason.
Planning reports holds without creating build state or calling a gate or deploy.
Ordinary two-parent merges need one matching merged PR and its actual head parent.
Squash/rebase, direct commits and ambiguous associations are explicitly excluded.
Failed metadata reads refuse the plan. Path checks include deletion and rename
sources. Server changes need the configured reader's latest canonical full-head
`Security read: pass head=...` record. Legacy strings and per-PR pins grant nothing.
The record needs `Scope:` and `Tests:`; creation order wins over later edits.

## Release gates

`PIPELINE-STOP` and `BETA-HOLD` in the configured round, and `STOPPED` in beta state,
stop every mutating command. Checks repeat during commands and before writes.
The served live commit must contain `required_live_commit`; finding that commit on
main or in a prepared ref is insufficient. These scripts never remove a hold.

A separate checker supplies `state/PUBLIC-CHECK-PASS`, JSON with exactly `schema: 1`,
`source_head`, `config_sha256`, `rules_sha256` and `files`. `files` maps all five names
to SHA-256: `beta-build.sh`, `beta-build.py`, `beta-candidates.py`, `beta_runtime.py`,
`beta-exclude.txt`. Hashes must match both installed bytes and the named commit's
`scripts/ops/` blobs. Any source, helper, rule or configuration change requires a new
check. `check` verifies this evidence without writing it. Operators never self-seal.

Hosting identities must be distinct for stable and beta. Preparation creates no
project, domain, DNS record or setting. The approved private release plan owns those
steps, cost checks and hosted independence proof. Keep `enabled` false and all holds
until the owner approves the release, maintenance rehearsal and prerequisite proof.

## Build, publish and recover

After those approvals, `build` prints a build identifier. It records the pinned plan,
applied/skipped merges, full seal, command logs and output hashes in private state.
Conflicts are skipped; a combined gate/build failure publishes nothing. The final
tree must pass exclusions. A moving main or live base invalidates the attempt.
Use `publish IDENTIFIER` for that exact output, or `cycle` for build then publish.
Publication requires the configured account, CLI major and `--skip-domain` support.
It uploads to beta only, verifies identity/stamp/root/health, then assigns only beta's
alias. Stable is checked before and after writes. No stable promote or rollback
command exists here. Changed output or release approval refuses reuse.

`rollback` selects the previous recorded beta deployment on the same live base and
approval, probes it, and changes beta's alias only. There is no stable fallback.
A second consecutive rollback refuses, so it cannot restore the rejected release.
An unexpected stable change or unconfirmed post-write health latches `STOPPED`.
The operator reconciles provider state; do not blindly retry a failed write.
Private event records precede provider writes and retain build/main context.

Before database maintenance, pause the supervisor **and drain the hosted beta site**
explicitly. A stopped build loop or a shared lock does not stop existing requests.
After maintenance, prove compatibility, rebuild or restore a compatible beta release,
then let the owner release maintenance and holds. Channel independence requires
separate runtime settings and a hosted rehearsal; offline fakes cannot certify it.

Run the offline proof with `python3 -B tests/ops/test_beta.py`. All provider, network,
gate and build commands in that suite are scratch fixtures.
