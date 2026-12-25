# Test run summary (`test-summary/1`)

Every test run on the M5 leaves one summary: `summary.json`, and
`summary.md` beside it for people. The nightly parts job, Code Factory's
pre-check runner and the fast gate all write this one shape, through
`scripts/ci/test-summary.mjs`. A run that leaves no summary, or a summary
that cannot say which test failed or was running, is a defect in the runner.

Why: runs that ended "timed out" with no test named, or "red" with no
assertion, gave nobody anything to act on (Nathan, 22 December 2026).

## Shape

```json
{
  "schema": "test-summary/1",
  "runner": "nightly-parts | precheck | fast-gate",
  "run": "w12b-2cc047a4",
  "commit": "2cc047a408dd1a445805a42b7709621e4811d549",
  "start": "2026-12-22T16:00:00Z",
  "end": "2026-12-22T20:14:00Z",
  "seconds": 15240,
  "loadStart": 2.1,
  "loadPeak": 21.4,
  "outcome": "pass | red | deferred | setup-failed",
  "reason": null,
  "files": [
    {
      "file": "tests/acceptance/d06-generated.test.ts",
      "part": "3/18",
      "unit": "db1",
      "result": "pass | fail | timeout",
      "seconds": 412,
      "test": "the first failing test, or the test running at the timeout",
      "assertion": "the first line of its first error",
      "loadOnly": false
    }
  ],
  "units": [
    {
      "unit": "iso1",
      "result": "pass | fail | timeout",
      "exit": 124,
      "seconds": 3600,
      "step": "isolation suites 1/3",
      "log": "logs/iso1.log"
    }
  ],
  "reports": [
    {
      "key": "tests/acceptance/d06-generated.test.ts",
      "result": "opened | commented | failed",
      "issue": 3700,
      "error": null
    }
  ]
}
```

## Fields

- `commit`: the tree the tests ran on (`null` only when setup failed before it was known).
- `start`, `end`: UTC, ISO 8601, to the second. `seconds` is their difference.
- `loadStart`, `loadPeak`: the machine's 1-minute load average when the run
  started and the highest sample during it. Runners sample at least every 60 s.
- `outcome`: `pass` only when every file and unit passed and no report failed.
  `deferred` is a run that never started (the nightly job on a busy night);
  `reason` says why. `setup-failed` is a run that never reached its tests.
- `files`: one entry per test file (per part, for a suite run in parts),
  in the order they started.
  - `result: fail` always carries `test` (the full name of the first failing
    test) and `assertion` (the first line of its first error message).
  - `result: timeout` is a file that started and never finished. `test` names
    the test that was running when the limit ended it; when the file had not
    reached a test yet, `test` is `(before the first test)`. Never empty.
  - `loadOnly: true` marks a failure or timeout while the peak load during
    that file was over 16. Such a red gets one solo rerun before it counts
    (NATHAN-NO-OVERLOAD point 5). `loadOnly` is `false` on a pass.
- `units`: the runner's own jobs (a pre-check unit, a fast-gate step, a nightly
  setup step). A unit that timed out names in `step` the step that was running.
  A unit whose files are in `files` is red if any of them is.
- `reports`: one entry per failure sent to GitHub (see below). A `failed`
  entry turns the outcome red even when every test passed.

## Where the data comes from

A run sets `TEST_PROGRESS_FILE` to a path of its own. `vitest.config.ts`
then adds `scripts/vitest-progress.mjs` to the reporters, and
`scripts/db-conformance.mjs` passes it to each suite it runs. The reporter
appends one JSON line per event, as it happens, so a run killed at its limit
still shows the test it was in:

```json
{"t":1766419200.1,"event":"file-start","file":"tests/x.test.ts","part":null}
{"t":1766419201.4,"event":"test-start","file":"tests/x.test.ts","test":"x > does y"}
{"t":1766419202.0,"event":"test-end","file":"tests/x.test.ts","test":"x > does y","result":"fail","assertion":"expected 1 to be 2"}
{"t":1766419202.1,"event":"file-end","file":"tests/x.test.ts","result":"fail"}
```

A log with no progress file is read for `db-conformance` verdict and
`failed assertion in` lines, so older trees still give per-file results.

## Making a summary

```sh
node scripts/ci/test-summary.mjs build --out <dir> --runner precheck --run <id> \
  --commit <sha> --start <epoch> --end <epoch> --load <load.tsv> \
  --unit <name>:<exit>:<seconds>:<log>[:<progress.jsonl>] ...
```

`<load.tsv>` holds one `<epoch> <1-minute load>` line per sample.

## The results log agents read

Every `build` adds one line to `$TEST_RESULTS_DIR/runs.jsonl` (by default
`~/.local/state/m5-test-results/`), the M5's one standing record of test runs:

```json
{
  "schema": "test-results-log/1",
  "id": "precheck/w12b-2cc047a4/2026-12-22T16:00:00Z",
  "runner": "precheck",
  "project": "LaunchAstro/ops-astro",
  "run": "w12b-2cc047a4",
  "commit": "2cc047a4...",
  "start": "...",
  "end": "...",
  "outcome": "red",
  "fail": 27,
  "timeout": 0,
  "loadOnly": 3,
  "unnamed": 3,
  "summary": "/abs/path/summary.json"
}
```

`unnamed` counts units that went wrong with no file named: a run that gave
no usable result. When `TEST_RESULTS_EVENTS` names a round's `events.log`,
`build` also appends
`<UTC> TEST-RUN <runner> <run> outcome=<o> fail=<n> timeout=<n> loadOnly=<n> id=<id> summary=<path>`.

The agent watching the log (the round's watch loop, or its orchestrator)
acts on every entry that is not a pass and records it:

```sh
node scripts/ci/test-summary.mjs action <id> ticket|fix-lane|solo-rerun|unusable|none-needed --by <label> --ref <#n, lane or path>
node scripts/ci/test-summary.mjs missed   # prints every red entry with no action; exit 1 if any
```

A real red gets a ticket and a fix lane; a load-only red gets one solo rerun;
an `unnamed` unit goes on the list of tests that give no usable result.

## Failures reach people

```sh
node scripts/ci/test-summary.mjs report <dir>/summary.json --repo <owner/name> [--label test-red]
```

For each failed or timed-out file (or unit with no files), one open issue
titled `test red: <file or unit>`, labelled `test-red` and `type: bug`: a
comment on it when one is open, a new issue otherwise. A `loadOnly` red is not
reported yet: its entry reads `rerun-first` until its one solo rerun. Each
outcome lands in `reports`, and the command exits 1 when any report failed.
The issue or comment gives only the file or unit, `red` or `timeout`, and the
results-log entry. Everything else stays in the run's summary until an agent
has judged the failure and calls `ticket`.

The agent acting on the entry then completes the ticket for a real failure
(one ticket per cause):

```sh
node scripts/ci/test-summary.mjs ticket <summary.json> <file or unit> --repo <owner/name> --by <label> \
  --section <Work Map section> --severity major|minor --reason <why> \
  --check <test file:line> --code <file:line under test> \
  (--cause <what the evidence shows> | --cause-not-found <what was checked>) [--test-bug]
```

- Severity follows the Work Map's bug ratings: `major` breaks a user path,
  security, data or money; `minor` is the rest. The reason goes in the body.
- `--test-bug`: the test itself is at fault (stale after a deliberate change).
  Still a ticket, minor unless it hides a real fault; labelled `test-bug`.
- `--security`: section and type only, no severity, and nothing beyond the
  test name in the body; the detail stays in the private log the entry points to.
- Labels: `test-red`, `type: bug`, `area: <section>`, and `severity:<major|minor>`
  except on a security finding. Log paths appear as `~/...`.
- The ticket is logged as a `ticket` action against the run's entry. The agent
  also adds it to the Work Map's bug lists, so the map counts it.
