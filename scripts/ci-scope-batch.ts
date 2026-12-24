// SPDX-License-Identifier: AGPL-3.0-only
// The suites a self-hosted pre-check batch leaves out, for scripts/ci-scope.ts:
// `batchOnlyWhenTouched` in scripts/ci-scope.json maps each one to its inputs.

/** Each suite a batch may leave out, with the path prefixes that are its inputs. */
export type BatchRules = Readonly<Record<string, readonly string[]>>;

export const isPrefixList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((p) => typeof p === 'string' && p !== '');

export const isBatchRules = (value: unknown): value is BatchRules =>
  typeof value === 'object' &&
  value !== null &&
  Object.values(value).every((inputs) => isPrefixList(inputs));

/**
 * The suites a pre-check batch leaves out: on a merge group run by the
 * self-hosted M5 runner (RUNNER_ENVIRONMENT), each `batchOnlyWhenTouched` suite
 * none of whose inputs the group changed. Anything else, a group whose changed
 * files could not be read or are none included, leaves nothing out, so it
 * fails towards running (Q85: d06-generated stays in the nightly on main and in
 * a batch that touches its inputs).
 */
export const batchLeavesOut = (
  event: string,
  runner: string,
  changed: readonly string[] | undefined,
  rules: BatchRules,
): string[] => {
  if (event !== 'merge_group' || runner !== 'self-hosted') return [];
  if (changed === undefined || changed.length === 0) return [];
  return Object.entries(rules)
    .filter(([, inputs]) => !changed.some((path) => inputs.some((p) => path.startsWith(p))))
    .map(([suite]) => suite);
};

/** What `read` returns, or undefined when it cannot be read. */
const readable = (read: () => readonly string[]): readonly string[] | undefined => {
  try {
    return read();
  } catch {
    return undefined;
  }
};

/** The suites this run leaves out, one logged line each. Only a merge group's changes are read. */
export const leftOutOfBatch = (
  event: string,
  rules: BatchRules,
  groupChanges: () => readonly string[],
): string[] => {
  if (event !== 'merge_group') return [];
  const runner = process.env['RUNNER_ENVIRONMENT'] ?? '';
  const leftOut = batchLeavesOut(event, runner, readable(groupChanges), rules);
  for (const suite of leftOut) {
    console.error(
      `ci-scope: ${suite}: left out of this pre-check batch, none of its inputs changed`,
    );
  }
  return leftOut;
};
