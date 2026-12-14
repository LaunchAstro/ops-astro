// SPDX-License-Identifier: AGPL-3.0-only
//
// The Projects board's name cell (MP-5-9, BOARDS P-30, P-32, P-33). The tick
// completes or reopens through the page's one completion transition; on a
// task the reader's agent holds it says it sends the work to review. A plain
// click opens the task after 500ms, the window a double-click needs; a second
// plain click inside it, however slow, renames in place instead, Enter or blur
// saving, Escape cancelling, a blank or unchanged name saving nothing. A plain
// click on the task the panel already shows follows the link to its full page
// (50bf). A Shift-click opens it beside at once. The hover box holds the timer
// (only when the page can start one), add subtask, and the bin (only when the
// page can ask to delete). Modified clicks keep the link's own behaviour, so
// middle-click still opens the page. The row the reader's timer
// runs on shows a pulsing dot beside its name and its own Stop, always in view.

import { useEffect, useRef, useState, type CSSProperties, type ReactElement } from 'react';
import type { ProjectRow, RowActions } from '../board/projects.ts';
import type { RowPlace } from '../board/nest.ts';
import { Subtasks } from './ProjectSubtasks.tsx';
import { Icon } from '../primitives/Icon.tsx';

const OPEN_DELAY_MS = 500;
const followsLink = (
  event: Pick<MouseEvent, 'button' | 'metaKey' | 'ctrlKey' | 'altKey'>,
): boolean => event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey;

export interface ProjectNameProps {
  readonly row: ProjectRow;
  readonly href: string;
  readonly actions?: RowActions | undefined;
  /** Where the row sits under its parents, when the board nests its rows. */
  readonly place?: RowPlace | undefined;
}

export function ProjectName(props: ProjectNameProps): ReactElement {
  const { row, href, actions, place } = props;
  const depth = place?.depth ?? 0;
  return (
    <div
      className="cbd__name"
      {...(depth === 0
        ? {}
        : { 'data-depth': depth, style: { '--depth': depth } as CSSProperties })}
    >
      {actions?.onTick === undefined ? null : (
        <input
          className="cbd__tick"
          type="checkbox"
          checked={row.completed}
          aria-label={tickLabel(row)}
          {...(row.toReview === true ? { title: REVIEW } : {})}
          onChange={() => {
            actions.onTick?.(row, !row.completed);
          }}
        />
      )}
      <NameOrRename row={row} href={href} {...(actions === undefined ? {} : { actions })} />
      {place === undefined || place.subtasks === 0 ? null : <Subtasks row={row} place={place} />}
      {actions?.timing === row.id ? <Running row={row} actions={actions} /> : null}
      {actions === undefined ? null : <Routes row={row} href={href} actions={actions} />}
    </div>
  );
}

/** The running timer's dot, and Stop when the page can stop it. */
function Running(props: { readonly row: ProjectRow; readonly actions: RowActions }): ReactElement {
  const { row, actions } = props;
  return (
    <>
      <span
        className="cbd__timing"
        data-timing
        role="img"
        aria-label="Timer running"
        title="Timer running"
      />
      {actions.onStopTimer === undefined ? null : (
        <button
          className="btn btn--secondary cbd__stop"
          type="button"
          data-timer-stop
          aria-label={`Stop the timer on ${row.name}`}
          onClick={() => {
            actions.onStopTimer?.(row);
          }}
        >
          <Icon name="stop" size="xs" />
          Stop
        </button>
      )}
    </>
  );
}

/** The tick on a task the reader's agent holds sends the work to review (P-30). */
const REVIEW = 'The agent’s work is done — send it to Needs review for your confirmation';

function tickLabel(row: ProjectRow): string {
  if (row.completed) return `Reopen ${row.name}`;
  return row.toReview === true ? `Send ${row.name} to review` : `Complete ${row.name}`;
}

/** Whether `row` is the one open beside the board, by `door`. */
export const isOpened = (
  actions: RowActions | undefined,
  row: ProjectRow,
  door: 'open' | 'reply' | 'add-first',
): boolean =>
  actions?.opened?.id === row.id && actions.opened.door === door && actions.opened.origin !== 'row';

/** The name as a link, or, after a double-click, the rename input. */
function NameOrRename(props: ProjectNameProps): ReactElement {
  const { row, href, actions } = props;
  // The row as the rename opened on it: its name is typed over that one.
  const [renaming, setRenaming] = useState<ProjectRow | null>(null);
  const { opening, stopOpening } = useOpening();

  if (renaming !== null) {
    return (
      <Rename
        row={renaming}
        onDone={(title) => {
          if (title !== null && actions?.onRename?.(renaming, title) === false) return false;
          setRenaming(null);
          return true;
        }}
      />
    );
  }
  return (
    <a
      className="cbd__nm"
      href={href}
      data-panel-door={isOpened(actions, row, 'open') ? 'open' : undefined}
      onClick={(event) => {
        const onOpen = actions?.onOpen;
        if (onOpen === undefined || followsLink(event)) return;
        const waiting = opening.current !== null;
        stopOpening();
        if (followsToPage(event, row, waiting, actions)) return;
        event.preventDefault();
        if (event.shiftKey) return onOpen(row, true);
        // A second plain click while the open waits, however slow, is a rename.
        if (waiting && actions?.onRename !== undefined) return setRenaming(row);
        opening.current = setTimeout(() => {
          opening.current = null;
          onOpen(row);
        }, OPEN_DELAY_MS);
      }}
      onDoubleClick={(event) => {
        // A Shift second click opened beside already; the browser's count makes it no rename.
        if (actions?.onRename === undefined || event.shiftKey) return;
        event.preventDefault();
        stopOpening();
        setRenaming(row);
      }}
    >
      {row.name}
    </a>
  );
}

/** A plain click on the task the panel already shows goes to its full page, by the link (50bf). */
const followsToPage = (
  event: Pick<MouseEvent, 'shiftKey'>,
  row: ProjectRow,
  waiting: boolean,
  actions: RowActions | undefined,
): boolean => !event.shiftKey && !waiting && actions?.showing === row.key;

/** The open a plain click starts, waiting `OPEN_DELAY_MS`, and how to stop it. */
function useOpening() {
  const opening = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stopOpening = (): void => {
    if (opening.current !== null) clearTimeout(opening.current);
    opening.current = null;
  };
  useEffect(() => stopOpening, []);
  return { opening, stopOpening };
}

/**
 * The rename input: Enter or blur hands back the new name, Escape hands back
 * null, and so does a blank or unchanged name (P-32).
 */
function Rename(props: {
  readonly row: ProjectRow;
  readonly onDone: (title: string | null) => void | boolean;
}): ReactElement {
  const [draft, setDraft] = useState(props.row.name);
  // Set once the edit is settled, so the blur that follows Enter or Escape
  // (the input leaving the page) hands back nothing a second time.
  const settled = useRef(false);
  const finish = (save: boolean): void => {
    if (settled.current) return;
    const title = draft.trim();
    if (props.onDone(save && title !== '' && title !== props.row.name ? title : null) !== false)
      settled.current = true;
  };
  return (
    <input
      className="input cbd__rename"
      type="text"
      value={draft}
      aria-label={`Rename ${props.row.name}`}
      // oxlint-disable-next-line jsx-a11y/no-autofocus -- the person just asked to rename it
      autoFocus
      onChange={(event) => {
        setDraft(event.target.value);
      }}
      onKeyDown={(event) => {
        // A key that confirms an input method's candidate is the method's.
        if (event.nativeEvent.isComposing) return;
        if (event.key === 'Enter') finish(true);
        if (event.key === 'Escape') finish(false);
      }}
      onBlur={() => {
        finish(true);
      }}
    />
  );
}

/** The hover box (P-33): the timer when the page can start one, add subtask, the bin (50bf). */
function Routes(props: {
  readonly row: ProjectRow;
  readonly href: string;
  readonly actions: RowActions;
}): ReactElement {
  const { row, href, actions } = props;
  return (
    <span className="cbd__routes cbd__routes--pop">
      {actions.onStartTimer === undefined ? null : (
        <button
          className="cbd__route"
          type="button"
          data-route="timer"
          aria-label={`Start the timer on ${row.name}`}
          title="Start the timer"
          onClick={() => {
            actions.onStartTimer?.(row);
          }}
        >
          <Icon name="play" size="xs" />
        </button>
      )}
      <a
        className="cbd__route"
        data-route="subtask"
        href={`${href}#add-subtask`}
        data-panel-door={isOpened(actions, row, 'add-first') ? 'add-first' : undefined}
        onClick={(event) => {
          if (actions.onAddSubtask === undefined || followsLink(event)) return;
          event.preventDefault();
          actions.onAddSubtask(row, event.shiftKey);
        }}
        aria-label={`Add a subtask to ${row.name}`}
        title="Add a subtask"
      >
        +
      </a>
      <BinRoute row={row} actions={actions} />
    </span>
  );
}

/** The bin (50bf): asks the page to delete the task; drawn only when the page can. */
function BinRoute(props: {
  readonly row: ProjectRow;
  readonly actions: RowActions;
}): ReactElement | null {
  const { row, actions } = props;
  if (actions.onDelete === undefined) return null;
  return (
    <button
      className="cbd__route cbd__route--bin"
      type="button"
      data-route="bin"
      aria-label={`Delete ${row.name}`}
      title="Delete task"
      onClick={() => {
        actions.onDelete?.(row);
      }}
    >
      <Icon name="trash" size="xs" />
    </button>
  );
}
