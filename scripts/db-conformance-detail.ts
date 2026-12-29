// SPDX-License-Identifier: AGPL-3.0-only
//
// The failed-assertion detail scripts/db-conformance.mjs prints for one run
// item, from that item's vitest JSON report. Each item has a budget of its own:
// with one budget for the whole run, a split suite's first part failing many
// times left every later part ending `verdict failed` with no test named
// (d06-generated, nightly, 16 to 23 Dec 2026). Past the budget, each further
// failed test is still named on one line, without its detail.

/** The detail one run item may print, across its failed tests. */
export const ITEM_BUDGET: number = 16 * 1024;
/** The detail one failed test may print. */
export const ASSERTION_BUDGET: number = 4000;

/**
 * Lines for stderr naming each failed test in `report`, with its detail while
 * the item's budget lasts. `redact` is applied to every line before it is
 * counted or returned.
 */
interface Report {
  readonly testResults?: readonly {
    readonly assertionResults?: readonly {
      readonly status?: string;
      readonly fullName?: string;
      readonly title?: string;
      readonly failureMessages?: readonly unknown[];
    }[];
  }[];
}

export function failureDetail(
  report: Report | undefined,
  suite: string,
  part: string | undefined,
  redact: (text: string) => string,
): string[] {
  const where = `${suite}${part ? ` [${part}]` : ''}`;
  const lines: string[] = [];
  const past: string[] = [];
  let remaining = ITEM_BUDGET;
  for (const file of report?.testResults ?? []) {
    for (const assertion of file.assertionResults ?? []) {
      if (assertion.status !== 'failed') continue;
      const name = String(assertion.fullName ?? assertion.title ?? 'unnamed test');
      if (remaining === 0) {
        past.push(name);
        continue;
      }
      const detail = redact(
        `db-conformance: failed assertion in ${where}\n` +
          `  ${name}\n` +
          (assertion.failureMessages ?? []).map(String).join('\n'),
      );
      const bounded = detail.slice(0, Math.min(ASSERTION_BUDGET, remaining));
      lines.push(bounded);
      remaining -= bounded.length;
      if (bounded.length < detail.length) lines.push('db-conformance: assertion detail truncated.');
    }
  }
  if (past.length > 0) {
    lines.push(
      redact(
        `db-conformance: failed test past the detail budget in ${where}:\n` +
          past.map((name) => `  ${name}`).join('\n'),
      ),
    );
  }
  return lines;
}
