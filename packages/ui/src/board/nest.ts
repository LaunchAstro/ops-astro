// SPDX-License-Identifier: AGPL-3.0-only
//
// Subtasks nested under their parent row. A board whose rows name a parent
// draws only its top-level rows as its own; each parent opens to its
// subtasks as indented rows under it. A filter or a word keeps what it
// matches, the parents above a match (opened, so the match shows) and the
// subtasks under a match; nothing a filter finds is left unfindable.

/** Where a drawn row sits in the tree: what its name cell needs for the arrow and the indent. */
export interface RowPlace {
  /** 0 for a top-level row, 1 for its subtask, and so on. */
  readonly depth: number;
  /** How many subtasks are drawn under this row when it is open. */
  readonly subtasks: number;
  readonly open: boolean;
  readonly onToggle: () => void;
}

/** How a board reads its rows' tree: each row's parent, and whether it is served only as context. */
export interface Nesting<Row> {
  /** The row this one is a subtask of; absent for a top-level row. */
  readonly parentOf: (row: Row) => string | undefined;
  /** True for a parent served only so a matched subtask has somewhere to sit. */
  readonly context?: (row: Row) => boolean;
}

export interface Nested<Row> {
  /** The top-level rows to draw, in the order of `all`. */
  readonly roots: readonly Row[];
  /** The rows drawn under each row, in the order of `all`. */
  readonly kids: ReadonlyMap<string, readonly Row[]>;
  /** The rows a filter opened so a match under them shows. */
  readonly opened: ReadonlySet<string>;
  /** How many rows matched: context parents never count. */
  readonly matched: number;
}

/**
 * The tree over `all` the board's rows, keeping `hits` (the rows the view's
 * filters, words and mode kept) with their parents and subtasks. A row whose
 * parent is not among `all` is top-level. `filtering` says whether anything
 * narrowed the rows; only then does a match open the parents above it.
 */
export function nestRows<Row>(
  all: readonly Row[],
  hits: readonly Row[],
  key: (row: Row) => string,
  nesting: Nesting<Row>,
  filtering: boolean,
): Nested<Row> {
  const byKey = new Map(all.map((row) => [key(row), row]));
  const parentOf = (row: Row): string | undefined => {
    const parent = nesting.parentOf(row);
    return parent !== undefined && parent !== key(row) && byKey.has(parent) ? parent : undefined;
  };
  const children = childrenOf(all, parentOf);
  const matches = hits.filter((row) => nesting.context?.(row) !== true);
  const shown = new Set<string>();
  const above = new Set<string>();
  for (const row of matches) {
    shown.add(key(row));
    // Up: every parent above a match. A loop in the data stops where it repeats.
    for (let up = parentOf(row); up !== undefined && !above.has(up);) {
      above.add(up);
      shown.add(up);
      const parent = byKey.get(up);
      up = parent === undefined ? undefined : parentOf(parent);
    }
  }
  // Down: every subtask under a match, for its arrow to open.
  const below = new Set<string>();
  const stack = matches.flatMap((row) => children.get(key(row)) ?? []);
  for (let next = stack.pop(); next !== undefined; next = stack.pop()) {
    if (below.has(key(next))) continue;
    below.add(key(next));
    shown.add(key(next));
    stack.push(...(children.get(key(next)) ?? []));
  }
  const drawn = all.filter((row) => shown.has(key(row)));
  return {
    roots: drawn.filter((row) => parentOf(row) === undefined),
    kids: childrenOf(drawn, parentOf),
    opened: filtering ? above : new Set(),
    matched: matches.length,
  };
}

/** The rows under each row, in the order given. */
function childrenOf<Row>(
  rows: readonly Row[],
  parentOf: (row: Row) => string | undefined,
): Map<string, Row[]> {
  const children = new Map<string, Row[]>();
  for (const row of rows) {
    const parent = parentOf(row);
    if (parent !== undefined) children.set(parent, [...(children.get(parent) ?? []), row]);
  }
  return children;
}
