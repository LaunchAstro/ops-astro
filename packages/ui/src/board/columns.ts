// SPDX-License-Identifier: AGPL-3.0-only
//
// The column width model (MP-5-1, B-18, CS-5.9): hide what the viewport drops,
// renormalise the survivors' shares, lift any column under its floor with the
// slack of the others, and when the floors alone exceed the card, give the
// table their sum so it scrolls inside the card and the page never scrolls
// sideways. A column under its label width goes tight: the head hides its
// words and centres its icon, and the cells follow (clipped, never ellipsed,
// in `4-board.css`). A person's dragged widths (MP-5-6) replace the declared
// shares and go through the same floors.

import type { ColumnSpec, ColumnWidths, Layout } from './types.ts';
import { isWidth } from './widths.ts';

/** The columns a viewport this wide draws, in their declared order. */
export function visibleColumns<Row>(
  columns: readonly ColumnSpec<Row>[],
  viewport: number,
): readonly ColumnSpec<Row>[] {
  return columns.filter((column) => column.hideBelow === undefined || viewport >= column.hideBelow);
}

/**
 * Shares to percentages with the pixel floors honoured. A column below its
 * floor is lifted to it and the deficit comes off the columns with slack, in
 * proportion to that slack. The caller guarantees the floors fit `available`.
 */
export function resolveShares<Row>(
  columns: readonly ColumnSpec<Row>[],
  available: number,
): readonly number[] {
  const total = columns.reduce((sum, column) => sum + column.share, 0) || 1;
  let widths = columns.map((column) => (column.share / total) * available);
  for (let pass = 0; pass < 4; pass += 1) {
    const current = widths;
    const short = columns.map((column, index) => Math.max(0, column.min - (current[index] ?? 0)));
    const deficit = short.reduce((sum, value) => sum + value, 0);
    if (deficit < 0.01) break;
    const slack = columns.map((column, index) => Math.max(0, (current[index] ?? 0) - column.min));
    const room = slack.reduce((sum, value) => sum + value, 0);
    if (room < 0.01) {
      widths = columns.map((column) => column.min);
      break;
    }
    widths = widths.map(
      (px, index) => px + (short[index] ?? 0) - ((slack[index] ?? 0) / room) * deficit,
    );
  }
  const sum = widths.reduce((total_, px) => total_ + px, 0) || 1;
  return widths.map((px) => (px / sum) * 100);
}

function preferredShares<Row>(
  columns: readonly ColumnSpec<Row>[],
  available: number,
  widths: ColumnWidths | null,
): readonly number[] {
  if (widths === null) return resolveShares(columns, available);
  const saved = [];
  for (const [index, column] of columns.entries()) {
    const supplied = Object.hasOwn(widths, column.key);
    const responsive = column.hideBelow !== undefined || column.compactBelow !== undefined;
    if (!supplied && (responsive || column.conditional === true)) continue;
    const share = supplied ? widths[column.key] : undefined;
    if (!isWidth(share)) return resolveShares(columns, available);
    saved.push({ ...column, index, share });
  }
  if (saved.length === columns.length) return resolveShares(saved, available);

  // A first drag omits hidden, compact and filtered-out columns. Reserve their
  // default shares, then divide the remaining space by the saved widths.
  const shares = [...resolveShares(columns, available)];
  const fraction = saved.reduce((sum, { index }) => sum + (shares[index] ?? 0), 0) / 100;
  const resized = resolveShares(saved, available * fraction);
  saved.forEach(({ index }, i) => {
    shares[index] = (resized[i] ?? 0) * fraction;
  });
  return shares;
}

/** Lay the board's columns out for one viewport and one card width. */
export function layoutColumns<Row>(
  columns: readonly ColumnSpec<Row>[],
  size: { readonly viewport: number; readonly available: number },
  widths: ColumnWidths | null = null,
): Layout {
  const shown = visibleColumns(columns, size.viewport);
  const isCompact = (column: ColumnSpec<Row>) =>
    column.compactBelow !== undefined && size.viewport < column.compactBelow;
  // Reserve icon-only cells before distributing shares. A saved wide share
  // takes effect again when its column shows the name.
  const fixed = shown.reduce((sum, column) => sum + (isCompact(column) ? column.min : 0), 0);
  const flexible = shown.filter((column) => !isCompact(column));
  const floors = shown.reduce((sum, column) => sum + column.min, 0);
  const overflow = floors > size.available;
  const width = overflow ? floors : size.available;
  const shares = preferredShares(flexible, width - fixed, widths);
  let next = 0;
  return {
    columns: shown.map((column) => {
      const compact = isCompact(column);
      const px = compact ? column.min : ((shares[next++] ?? 0) / 100) * (width - fixed);
      const pct = (px / width) * 100;
      const tight = compact || column.iconOnly === true || px < column.labelWidth;
      return {
        key: column.key,
        pct,
        px,
        tight,
        compact,
        align: tight ? 'center' : column.align,
      };
    }),
    tableWidth: overflow ? floors : null,
  };
}
