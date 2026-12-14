// SPDX-License-Identifier: AGPL-3.0-only
//
// The board machine drawn (U09 and U13, DS-COMP-16 and DS-COMP-17): the
// command bar (search, the funnel menu of every filter, Reset columns, undo,
// redo, Clear all and the freshness stamp), the chip row (presets, modes and a
// tag chip for every filter the row cannot show), the reading line, and the
// table laid out by the width model with sortable, keyboard-operable heads and
// resize grips. A mode swaps the table for its own surface over the same rows,
// or narrows the table to some of them.
// The command bar is drawn into the page's title row when the page hands one
// over, and leaves it whenever the board is not the panel showing (D-03). The
// chip row and the heads stick under the chrome; the board publishes the chip
// row's height as `--catbar-h` for the heads' offset.
//
// It draws only the rows it is handed, which are the rows the viewer may
// read; the withheld count arrives as a number and is only ever printed.
// Everything a person changes here is view state: it goes through the
// machine's history and into the address, and never writes a record. Column
// widths (MP-5-6) go through the history too, but not into the address: they
// are the person's own, handed out through `onWidths` for the one store.

import { useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { createPortal } from 'react-dom';
import { Empty } from '../primitives/Absence.tsx';
import { rankFacets, type RankedFacet } from '../board/funnel.ts';
import { narrowRows, readingLine } from '../board/filters.ts';
import { sortRows } from '../board/sort.ts';
import { nestRows, type Nested } from '../board/nest.ts';
import type { BoardAction, BoardContext, BoardView, Facet } from '../board/types.ts';
import type { BoardMachineProps } from './board-props.ts';
import {
  useBoardMachine,
  useChipRowFit,
  useColumnDrag,
  useFunnelMenu,
  useMeasuredWidth,
  useViewport,
} from './board-hooks.ts';
import { ChipRow } from './BoardChips.tsx';
import { CommandBar } from './BoardCommandBar.tsx';
import { Table } from './BoardTable.tsx';
import type { Drawn } from './BoardRows.tsx';

type Nest<Row> = NonNullable<Drawn<Row>['nest']>;

export type { BoardMachineProps, BoardMode } from './board-props.ts';

/**
 * Every facet offered in this mount, the current ones first (#902). The
 * machine reads a filter's kind from these, so a filter still on after a
 * reread dropped the rows that offered it narrows to nothing and keeps its
 * kind, rather than silently widening. A filter never offered here (an
 * unknown one in the address) is not among them.
 */
function useKnownFacets<Row>(offered: readonly Facet<Row>[]): readonly Facet<Row>[] {
  const seen = useRef(new Map<string, Facet<Row>>());
  // Kept once the render commits, so a render React discards leaves no label.
  useLayoutEffect(() => {
    for (const facet of offered) seen.current.set(facet.id, facet);
  }, [offered]);
  return useMemo(() => {
    const gone = [...seen.current.values()].filter(
      (one) => !offered.some((facet) => facet.id === one.id),
    );
    return gone.length === 0 ? offered : [...offered, ...gone];
  }, [offered]);
}

/**
 * The offered facets and the gone ones still on: what the bar, the chips and
 * the body draw, and what a step reads a filter from. A gone facet not on is
 * no word a new search can mean (#902). Row counts (`rankFacets`) stay on the
 * offered ones, once per set of rows, never per drag move.
 */
const heldOf = <Row,>(known: readonly Facet<Row>[], offered: number, on: readonly string[]) =>
  known.filter((facet, at) => at < offered || on.includes(facet.id));

/** The funnel menu's entries: the offered facets by count, then each held one, ticked, at none. */
const withHeld = <Row,>(
  ranked: readonly RankedFacet[],
  held: readonly Facet<Row>[],
  offered: number,
) => (held.length === offered ? ranked : [...ranked, ...rankFacets([], held.slice(offered))]);

/** The context a step is taken in, given the filters on in the view it is taken on. */
function useStepContext<Row>(props: BoardMachineProps<Row>, known: readonly Facet<Row>[]) {
  const offered = props.facets.length;
  const { columns, presets, modes } = props;
  return useCallback(
    (on: readonly string[]): BoardContext<Row> => ({
      facets: heldOf(known, offered, on),
      columns,
      presets: presets ?? [],
      modes: modes ?? [],
    }),
    [known, offered, columns, presets, modes],
  );
}

/** No row, and no filter, word or mode on: nothing on the board for a person to drop. */
const isBare = (rows: readonly unknown[], view: BoardView): boolean =>
  rows.length === 0 && view.ids.length === 0 && view.text.length === 0 && view.mode === null;

export function BoardMachine<Row>(props: BoardMachineProps<Row>): ReactElement {
  const facets = useKnownFacets(props.facets);
  const context = useStepContext(props, facets);
  const ranked = useMemo(() => rankFacets(props.rows, props.facets), [props.rows, props.facets]);
  const card = useRef<HTMLDivElement>(null);
  const { machine, dispatch } = useBoardMachine(context, props, props, card);
  const held = heldOf(facets, props.facets.length, machine.view.ids);
  const bare = props.nothing !== undefined && isBare(props.rows, machine.view);
  const available = useMeasuredWidth(card, props.width, !bare);
  const viewport = useViewport(props.viewport, available);
  const drag = useColumnDrag(props.columns, { viewport, available }, machine.view.widths, dispatch);
  const menu = useFunnelMenu();
  const chipRow = useRef<HTMLDivElement>(null);
  useChipRowFit(chipRow, card);
  if (bare) return <>{props.nothing}</>;
  const command = (
    <CommandBar
      facets={held}
      names={props.rows.map((row) => props.name(row))}
      noun={props.noun}
      machine={machine}
      ranked={withHeld(ranked, held, props.facets.length)}
      presets={props.presets ?? []}
      menu={menu}
      changedAt={props.changedAt ?? null}
      now={props.now ?? new Date()}
      dispatch={dispatch}
    />
  );
  const toolbar = props.bar;
  const bar = props.hidden === true ? null : toolbar ? createPortal(command, toolbar) : command;
  return (
    <div className="cbd" data-board="" ref={card} hidden={props.hidden === true}>
      {bar}
      <ChipRow
        chipRow={chipRow}
        rows={topLevel(props.rows, props.rowKey, props.nesting)}
        presets={props.presets ?? []}
        modes={props.modes ?? []}
        facets={held}
        hay={props.hay}
        view={machine.view}
        dispatch={dispatch}
      />
      <BoardBody {...props} facets={held} view={machine.view} drag={drag} dispatch={dispatch} />
    </div>
  );
}

/** The reading line, then the mode's own surface, the empty state or the table. */
function BoardBody<Row>(
  props: BoardMachineProps<Row> & {
    readonly view: BoardView;
    readonly drag: ReturnType<typeof useColumnDrag<Row>>;
    readonly dispatch: (action: BoardAction) => void;
  },
): ReactElement {
  const { view, drag, dispatch } = props;
  const narrowed = narrowRows(props.rows, view, props.facets, props.hay);
  const mode = (props.modes ?? []).find((one) => one.id === view.mode);
  const keep = mode?.narrow;
  const moded = keep === undefined ? narrowed : narrowed.filter((row) => keep(row));
  const tree = useTree(props, moded, view, keep !== undefined);
  const sorted = sortRows(tree?.roots ?? moded, view.sort, props.columns);
  const surface = mode?.render;
  const shown = tree === null ? moded.length : tree.filtering ? tree.matched : tree.roots.length;
  const line = readingLine(view, props.facets, shown, props.withheld);
  const empty = mode?.empty ?? props.empty;
  return (
    <>
      {surface ? (
        surface(moded)
      ) : sorted.length === 0 ? (
        <div className="cbd__empty">
          <Empty title={empty.title} description={empty.description} />
        </div>
      ) : (
        <Table
          layout={drag.layout.columns}
          tableWidth={drag.layout.tableWidth}
          columns={props.columns}
          rows={sorted}
          sort={view.sort}
          groups={props.groups}
          rowKey={props.rowKey}
          cell={props.cell}
          nest={tree?.nest}
          onActivate={props.onActivate}
          rowDoor={props.rowDoor}
          onSort={(key) => {
            dispatch({ type: 'sort', key });
          }}
          grip={{ live: drag.live?.key ?? null, start: drag.start, nudge: drag.nudge }}
        />
      )}
      {line === '' ? null : <p className="cbd__read">{line}</p>}
    </>
  );
}

/**
 * The board's rows as a tree when it nests them, with which rows are open:
 * folded by default, a parent a filter opened is open until it is folded, and
 * a person's own fold or unfold wins either way. Null when the board does not nest.
 */
function useTree<Row>(
  props: BoardMachineProps<Row>,
  moded: readonly Row[],
  view: BoardView,
  narrowedByMode: boolean,
): (Nested<Row> & { readonly filtering: boolean; readonly nest: Nest<Row> }) | null {
  const [chosen, setChosen] = useState<ReadonlyMap<string, boolean>>(new Map());
  const { nesting, rowKey } = props;
  if (nesting === undefined) return null;
  const filtering =
    view.ids.length > 0 ||
    view.text.length > 0 ||
    narrowedByMode ||
    props.rows.some((row) => nesting.context?.(row) === true);
  const nested = nestRows(props.rows, moded, rowKey, nesting, filtering);
  const open = (row: Row): boolean => chosen.get(rowKey(row)) ?? nested.opened.has(rowKey(row));
  const nest: Nest<Row> = {
    kids: (row) => sortRows(nested.kids.get(rowKey(row)) ?? [], view.sort, props.columns),
    open,
    onToggle: (row) => {
      const next = !open(row);
      setChosen((was) => new Map([...was, [rowKey(row), next]]));
    },
  };
  return { ...nested, filtering, nest };
}

/** The rows a board nests drawn as its own: a preset counts tasks, not their subtasks. */
function topLevel<Row>(
  rows: readonly Row[],
  rowKey: (row: Row) => string,
  nesting: BoardMachineProps<Row>['nesting'],
): readonly Row[] {
  if (nesting === undefined) return rows;
  const keys = new Set(rows.map((row) => rowKey(row)));
  return rows.filter((row) => {
    const parent = nesting.parentOf(row);
    return parent === undefined || !keys.has(parent);
  });
}
