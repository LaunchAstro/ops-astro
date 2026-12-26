// SPDX-License-Identifier: AGPL-3.0-only
//
// What the upgrade drill (scripts/local/upgrade-drill.mjs) prints for an error
// it did not raise itself. The runner's message quotes the failed statement
// and the server's error may quote a row, so the message is never printed. A
// migration failure is named by its version and SQLSTATE; any other error by
// its class, its SQLSTATE when it has one, and the first stack frame inside the
// repository (outside installed packages), as a repo-relative file and line.
// That frame is what lets a reader find the fault: `TypeError; its message is
// withheld` alone left two runtime suites red for days with nothing to go on.

import { relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const FRAME = /(?:\(|\bat )((?:file:\/\/)?\/[^\s()]+?):(\d+):\d+\)?$/u;

/** The first stack frame inside `root` and outside node_modules, as `file:line`. */
function raisedAt(stack: string, root: string): string | undefined {
  for (const line of stack.split('\n').slice(1)) {
    const match = FRAME.exec(line.trim());
    if (match === null) continue;
    const [, where = '', number = ''] = match;
    const path = where.startsWith('file://') ? fileURLToPath(where) : where;
    const inside = relative(root, path);
    if (inside === '' || inside.startsWith('..') || inside.split(sep).includes('node_modules'))
      continue;
    return `${inside.split(sep).join('/')}:${number}`;
  }
  return undefined;
}

/** One line for an error the drill did not raise itself, with no message text. */
export function describeForeignError(error: unknown, root: string): string {
  const e = error as
    | { name?: string; message?: string; code?: string; cause?: { code?: string }; stack?: string }
    | undefined;
  const code = [e?.cause?.code, e?.code].find((c) => /^[0-9A-Z]{5}$/u.test(c ?? ''));
  const state = code === undefined ? '' : ` (SQLSTATE ${code})`;
  const failed = /^migrate: (\S+) (?:failed|ended the run's transaction) on:/u.exec(
    e?.message ?? '',
  );
  if (failed)
    return `migration ${failed[1] ?? ''} failed${state}; its statement and the server's message are withheld`;
  const at = typeof e?.stack === 'string' ? raisedAt(e.stack, root) : undefined;
  return (
    `${e?.name ?? 'Error'}${state}; its message is withheld, as it may quote a row; ` +
    (at === undefined ? 'raised outside the repository' : `raised at ${at}`)
  );
}
