// SPDX-License-Identifier: AGPL-3.0-only
// Actions taken on results-log entries, and the entries no action names.

import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { die, iso, jsonLines, resultsDir } from './common.mjs';

const ACTIONS = ['ticket', 'fix-lane', 'solo-rerun', 'unusable', 'none-needed'];

export const appendAction = (entry, kind, by, ref) => {
  mkdirSync(resultsDir(), { recursive: true });
  appendFileSync(
    join(resultsDir(), 'actions.jsonl'),
    `${JSON.stringify({ t: iso(Date.now() / 1000), entry, action: kind, by, ref })}\n`,
  );
};

/** `action <id> <kind> --by <label> --ref <ref>`: one action against an entry the log holds. */
export const action = (opts) => {
  const [entry, kind] = opts._;
  if (!entry || !kind || !opts.by || !opts.ref)
    die('action needs <entry id> <action> --by <label> --ref <ref>');
  if (!ACTIONS.includes(kind)) die(`action is one of ${ACTIONS.join(', ')}`);
  if (!jsonLines(join(resultsDir(), 'runs.jsonl')).some((e) => e.id === entry))
    die(`no entry ${entry} in the results log`);
  appendAction(entry, kind, opts.by, opts.ref);
};

/** `missed`: every entry that is not a pass, a deferral or acted on; exit 1 if any. */
export const missed = () => {
  const acted = new Set(jsonLines(join(resultsDir(), 'actions.jsonl')).map((a) => a.entry));
  const open = jsonLines(join(resultsDir(), 'runs.jsonl')).filter(
    (e) => e.outcome !== 'pass' && e.outcome !== 'deferred' && !acted.has(e.id),
  );
  for (const e of open) console.log(e.id);
  process.exit(open.length > 0 ? 1 : 0);
};
