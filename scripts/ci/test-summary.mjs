#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// One summary per M5 test run, in the shape docs/ci/test-summary.md sets out,
// and the standing results log agents read. The parts are in test-summary/.
//
//   test-summary.mjs build --out <dir> --runner <name> --run <id> --commit <sha>
//     --start <epoch> --end <epoch> [--load <load.tsv>] [--project <owner/name>]
//     [--outcome deferred|setup-failed --reason <text>]
//     --unit <name>:<exit>:<seconds>:<log>[:<progress.jsonl>] ...
//   test-summary.mjs report <summary.json> --repo <owner/name> [--label test-red]
//   test-summary.mjs ticket <summary.json> <file or unit> --repo <owner/name> --by <label>
//     --section <s> (--severity major|minor --reason <why> --check <file:line>
//     --code <file:line> (--cause <text> | --cause-not-found <what was checked>)
//     [--test-bug] | --security)
//   test-summary.mjs action <entry id> <action> --by <label> --ref <ticket, lane or path>
//   test-summary.mjs missed
//
// The results log is $TEST_RESULTS_DIR (default ~/.local/state/m5-test-results):
// runs.jsonl, one line per run, and actions.jsonl, one line per action taken on
// an entry. When $TEST_RESULTS_EVENTS names a round's events.log, `build` adds
// one TEST-RUN line to it. Exit 0 on success (a red run is still a summary
// made), 1 when a report, a ticket or the missed check fails, 2 on bad use.

import { die, options } from './test-summary/common.mjs';
import { action, missed } from './test-summary/results-log.mjs';
import { build } from './test-summary/summary.mjs';
import { report, ticket } from './test-summary/tickets.mjs';

const commands = { build, report, ticket, action, missed };
const [command, ...rest] = process.argv.slice(2);
const run = commands[command];
if (run === undefined)
  die('usage: test-summary.mjs build|report|ticket|action|missed (see the file)');
else run(options(rest));
