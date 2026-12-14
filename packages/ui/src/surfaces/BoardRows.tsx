// SPDX-License-Identifier: AGPL-3.0-only
//
// The board table's body rows (U09, U13): each row's cells, a click or Enter
// on the row outside its controls opening it, the rows under group banners
// when the board groups them (MP-5-11), and a parent's subtasks drawn
// indented under it while it is open (#3292).

import type { ReactElement, ReactNode } from 'react';
import type { LaidColumn } from '../board/types.ts';
import type { RowPlace } from '../board/nest.ts';
import type { BoardMachineProps } from './board-props.ts';
import { GroupHeading } from './board-parts.tsx';

const ROW_CONTROLS =
  'a,button,input,select,textarea,summary,[role="button"],[role="checkbox"],[role="listbox"],[role="option"],[contenteditable],.cbd__cell.is-editing';

export interface Drawn<Row> {
  readonly layout: readonly LaidColumn[];
  readonly rows: readonly Row[];
  readonly groups: BoardMachineProps<Row>['groups'];
  readonly rowKey: (row: Row) => string;
  readonly cell: (row: Row, key: string, place?: RowPlace) => ReactNode;
  readonly onActivate?: ((row: Row, beside: boolean) => void) | undefined;
  readonly rowDoor?: ((row: Row) => string | undefined) | undefined;
  /** The subtasks under each row, drawn indented under it while it is open. */
  readonly nest?:
    | {
        readonly kids: (row: Row) => readonly Row[];
        readonly open: (row: Row) => boolean;
        readonly onToggle: (row: Row) => void;
      }
    | undefined;
}

/** One row, and where it sits in its tree when the board nests its rows. */
type RowProps<Row> = Drawn<Row> & { readonly row: Row; readonly place?: RowPlace | undefined };

/** The rows in order, under a banner for each group that has any when the board groups them. */
function BodyRow<Row>(props: RowProps<Row>): ReactElement {
  const { row, place } = props;
  return (
    <tr
      key={props.rowKey(row)}
      data-row={props.rowKey(row)}
      data-panel-door={props.rowDoor?.(row)}
      tabIndex={props.onActivate === undefined ? undefined : 0}
      onClick={(event) => {
        if (
          props.onActivate === undefined ||
          event.defaultPrevented ||
          event.button !== 0 ||
          event.metaKey ||
          event.ctrlKey ||
          event.altKey
        )
          return;
        if (!(event.target instanceof Element) || event.target.closest(ROW_CONTROLS) !== null)
          return;
        props.onActivate(row, event.shiftKey);
      }}
      onKeyDown={(event) => {
        if (
          props.onActivate === undefined ||
          event.defaultPrevented ||
          event.target !== event.currentTarget ||
          event.metaKey ||
          event.ctrlKey ||
          event.altKey
        )
          return;
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        props.onActivate(row, event.shiftKey);
      }}
    >
      {props.layout.map((column) => (
        <td
          key={column.key}
          data-key={column.key}
          data-align={column.align}
          data-tight={column.tight ? '' : undefined}
        >
          {props.cell(row, column.key, place)}
        </td>
      ))}
    </tr>
  );
}

/** A row, then its subtasks while it is open; `path` stops a loop in the data. */
function withSubtasks<Row>(
  props: Drawn<Row>,
  row: Row,
  depth: number,
  path: ReadonlySet<string>,
): ReactElement[] {
  const { nest, rowKey } = props;
  if (nest === undefined) return [<BodyRow key={rowKey(row)} {...props} row={row} />];
  const kids = nest.kids(row).filter((kid) => !path.has(rowKey(kid)));
  const open = kids.length > 0 && nest.open(row);
  const onToggle = (): void => {
    nest.onToggle(row);
  };
  const place: RowPlace = { depth, subtasks: kids.length, open, onToggle };
  const drawn = [<BodyRow key={rowKey(row)} {...props} row={row} place={place} />];
  if (!open) return drawn;
  const below = new Set([...path, rowKey(row)]);
  return [...drawn, ...kids.flatMap((kid) => withSubtasks(props, kid, depth + 1, below))];
}

export function bodyRows<Row>(props: Drawn<Row>): ReactElement[] {
  const drawRow = (row: Row): ReactElement[] =>
    withSubtasks(props, row, 0, new Set([props.rowKey(row)]));
  const grouped = props.groups;
  if (grouped === undefined) return props.rows.flatMap((row) => drawRow(row));
  const seen = [...new Set(props.rows.map((row) => grouped.of(row)))];
  const order = [...grouped.order, ...seen.filter((group) => !grouped.order.includes(group))];
  return order.flatMap((group) => {
    const rows = props.rows.filter((row) => grouped.of(row) === group);
    if (rows.length === 0) return [];
    const folded = grouped.collapsed?.includes(group) === true;
    const drawn: ReactElement[] = [
      <tr
        className="cbd__grp"
        key={`group:${group}`}
        data-grp={group}
        data-collapsed={folded ? '' : undefined}
      >
        <td colSpan={props.layout.length}>
          <GroupHeading
            group={group}
            count={rows.length}
            reason={grouped.reason?.(rows) ?? null}
            folded={folded}
            onToggle={grouped.onToggle}
          />
        </td>
      </tr>,
    ];
    if (!folded) for (const row of rows) drawn.push(...drawRow(row));
    return drawn;
  });
}
