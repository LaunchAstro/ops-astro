// SPDX-License-Identifier: AGPL-3.0-only
//
// The Projects board (MP-5-8): the board machine handed the Projects rows,
// the columns and their cells. It opens on the work order, the arrow
// under Rank (P-20), and the rows it is handed are already in that order, so
// the sort's third press, the board's own order, is the work order too. The
// Client column drops when one client is shown (P-23). The rows gather under
// their statuses in the workflow's order, each banner with its waiting
// reasons (MP-5-11). The chip row carries All tasks, on at load (#2347), the
// viewer's own chip and the Review mode with its live count (MP-5-12).

import { useMemo, useState, type ReactElement, type ReactNode } from 'react';
import { usePageToolbar } from './PageToolbar.tsx';
import { BoardMachine } from './BoardMachine.tsx';
import type { BoardMachineProps } from './board-props.ts';
import { projectCell, type CellContext } from './ProjectCell.tsx';
import { ProjectName } from './ProjectName.tsx';
import {
  groupReason,
  projectColumns,
  statusOrder,
  type ProjectRow,
  type RowActions,
} from '../board/projects.ts';
import { clientFiltersIn, projectFacets } from '../board/project-facets.ts';
import { projectPresets, reviewBadge, REVIEW_MODE } from '../board/project-presets.ts';
import { sortRows } from '../board/sort.ts';
import type { Nesting, RowPlace } from '../board/nest.ts';

export interface ProjectsBoardProps {
  /** The rows the reader may read, as the board's read answered them. */
  readonly rows: readonly ProjectRow[];
  readonly withheld?: number;
  readonly changedAt?: string | null;
  /** The stage vocabulary, in its order: the stage editor's choices. */
  readonly stages: readonly string[];
  /** Where a row's record opens. */
  readonly href: (row: ProjectRow) => string;
  readonly address?: string;
  /** Revealed only when it belongs to the admitted rows handed to this board. */
  readonly target?: string;
  readonly onAddress?: (address: string) => void;
  readonly now?: Date;
  readonly width?: number;
  readonly viewport?: number;
  /** The signed-in person, whose own tasks the viewer preset narrows to. */
  readonly viewer?: string | null;
  /** The reader's owed count (INB-1), Review's count; the rows' own count when not given. */
  readonly owed?: number;
  readonly toolbar?: boolean;
  /** What a row can do (MP-5-9); the page owns the commands. */
  readonly actions?: RowActions;
  /** Whether its tab is not shown: a hidden board takes no Undo and writes no address. */
  readonly hidden?: boolean;
  /** The clients the reader reaches, by name: each a Client filter, with rows or none. */
  readonly clients?: readonly string[];
  /** The people the view filters by whom no row names: each an assignee filter. */
  readonly asked?: readonly { readonly id: string; readonly name: string }[];
  /** The page's empty state, drawn while there is no row and nothing narrows the view. */
  readonly nothing?: ReactNode;
  /** The person's stored column widths (MP-5-6); null or absent is the defaults. */
  readonly widths?: BoardMachineProps<ProjectRow>['widths'];
  readonly onWidths?: BoardMachineProps<ProjectRow>['onWidths'];
  readonly review?: (rows: readonly ProjectRow[]) => ReactNode;
  /** The status groups drawn folded to their heading and count. */
  readonly collapsedGroups?: readonly string[];
  /** With it, each status heading folds and unfolds its group; the page keeps the choice. */
  readonly onToggleGroup?: (group: string) => void;
}

const WORK_ORDER = { key: 'rank', dir: 'asc' } as const;

/** The address with the work order as its sort when it names none. */
function withWorkOrder(address: string): string {
  const params = new URLSearchParams(address.startsWith('?') ? address.slice(1) : address);
  if (!params.has('sort')) params.set('sort', `${WORK_ORDER.key}.${WORK_ORDER.dir}`);
  return params.toString();
}

const BOARD_EMPTY = {
  title: 'No task matches that.',
  description: 'Drop a filter or Clear all to widen the list.',
};

const REVIEW_EMPTY = {
  title: 'Nothing is waiting for your decision.',
  description: 'Press Review again to go back to every task.',
};

/** The chip row's presets and the Review mode with its live count (MP-5-12). */
function useChips(
  rows: readonly ProjectRow[],
  viewer: string | null,
  now: Date,
  board: Pick<ProjectsBoardProps, 'owed' | 'clients' | 'review' | 'asked'>,
) {
  const { owed, clients, asked } = board;
  const facets = useMemo(
    () => projectFacets(rows, now, viewer, clients, asked),
    [rows, now, viewer, clients, asked],
  );
  const presets = useMemo(() => projectPresets(rows, viewer), [rows, viewer]);
  const modes = useMemo(
    () => [
      {
        ...REVIEW_MODE,
        badge: reviewBadge(rows, owed),
        empty: REVIEW_EMPTY,
        ...(board.review === undefined ? {} : { render: board.review }),
      },
    ],
    [rows, owed, board.review],
  );
  return { facets, presets, modes };
}

/** The stage editor's choices: the vocabulary in its order, then stages in use outside it. */
function stageChoices(vocabulary: readonly string[], rows: readonly ProjectRow[]): string[] {
  const inUse = rows.flatMap((row) => (row.stage === null ? [] : [row.stage]));
  return [...new Set([...vocabulary, ...inUse])];
}

/** What every cell draws with: the clock, the links, the commands and the stage choices. */
function useCells(props: ProjectsBoardProps, now: Date): CellContext {
  const stages = useMemo(() => stageChoices(props.stages, props.rows), [props.stages, props.rows]);
  return {
    now,
    href: props.href,
    stages,
    ...(props.actions ? { actions: props.actions } : {}),
  };
}

/** A nested row's name carries its arrow and indent; every other cell is the board's own. */
const cellOf =
  (cells: CellContext) =>
  (row: ProjectRow, key: string, place?: RowPlace): ReactNode =>
    key === 'name' && place !== undefined ? (
      <ProjectName row={row} href={cells.href(row)} actions={cells.actions} place={place} />
    ) : (
      projectCell(row, key, cells)
    );

/** A subtask is drawn under its parent; a parent served only for a match below it is no match. */
const NESTING: Nesting<ProjectRow> = {
  parentOf: (row) => row.parent,
  context: (row) => row.context === true,
};

// oxlint-disable-next-line max-lines-per-function -- the board composes its shared machine with the complete typed configuration.
export function ProjectsBoard(props: ProjectsBoardProps): ReactElement {
  const viewer = props.viewer ?? null;
  const toolbar = usePageToolbar();
  // Every board opens on All tasks: only the address's own filters are on (#2347).
  const [opening] = useState(() => withWorkOrder(props.address ?? ''));
  const [address, setAddress] = useState(opening);
  // The real clock is taken again with every fresh read, so a day that turned is judged as the new one.
  const now = useMemo(() => props.now ?? new Date(), [props.now, props.rows, props.changedAt]);
  const { facets, presets, modes } = useChips(props.rows, viewer, now, props);
  const clientFilters = clientFiltersIn(address, facets);
  const columns = useMemo(
    () => projectColumns({ rows: props.rows, clientFilters }),
    [props.rows, clientFilters],
  );
  const rows = useMemo(() => sortRows(props.rows, WORK_ORDER, projectColumns({})), [props.rows]);
  const cells = useCells(props, now);
  const target = props.rows.find((row) => row.id === props.target || row.key === props.target);
  const statuses = useMemo(() => statusOrder(props.rows), [props.rows]);
  return (
    <BoardMachine<ProjectRow>
      hidden={props.hidden === true}
      bar={props.toolbar === false ? null : toolbar}
      {...passedOn(props)}
      rows={rows}
      withheld={props.withheld ?? 0}
      columns={columns}
      facets={facets}
      presets={presets}
      modes={modes}
      groups={{
        order: statuses,
        of: (row) => row.status,
        reason: groupReason,
        ...(props.collapsedGroups === undefined ? {} : { collapsed: props.collapsedGroups }),
        ...(props.onToggleGroup === undefined ? {} : { onToggle: props.onToggleGroup }),
      }}
      rowKey={(row) => row.id}
      cell={cellOf(cells)}
      nesting={NESTING}
      {...rowOpeners(props.actions)}
      hay={(row) => `${row.name} ${row.client ?? ''} ${row.assignee?.name ?? ''}`}
      name={(row) => row.name}
      noun="task"
      empty={BOARD_EMPTY}
      {...(props.nothing === undefined ? {} : { nothing: props.nothing })}
      address={opening}
      {...(target === undefined ? {} : { reveal: target.id })}
      onAddress={boardAddressChanged(setAddress, props.onAddress)}
      changedAt={props.changedAt ?? null}
      now={now}
    />
  );
}

/** What goes straight on to the machine: the sizes, and the person's widths to keep. */
function passedOn(props: ProjectsBoardProps) {
  return {
    widths: props.widths ?? null,
    ...(props.onWidths === undefined ? {} : { onWidths: props.onWidths }),
    ...(props.width === undefined ? {} : { width: props.width }),
    ...(props.viewport === undefined ? {} : { viewport: props.viewport }),
  };
}

function rowOpeners(
  actions: RowActions | undefined,
): Pick<BoardMachineProps<ProjectRow>, 'onActivate' | 'rowDoor'> {
  return {
    onActivate:
      actions?.onOpen === undefined
        ? undefined
        : (row, beside) => actions.onOpen?.(row, beside, 'row'),
    rowDoor: (row) =>
      actions?.opened?.origin === 'row' && actions.opened.id === row.id
        ? actions.opened.door
        : undefined,
  };
}

function boardAddressChanged(
  setAddress: (next: string) => void,
  onAddress: ProjectsBoardProps['onAddress'],
): (next: string) => void {
  return (next) => {
    setAddress(next);
    onAddress?.(next);
  };
}
