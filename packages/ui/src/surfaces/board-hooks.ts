// SPDX-License-Identifier: AGPL-3.0-only
//
// The board machine's state and effects (U09 and U13), one concern a hook: the
// machine and what follows its view out (the address and the widths to keep),
// the page-wide undo keys, the card's measured width, a column drag, the
// funnel menu's own state, and the chip row's fit. `BoardMachine` calls them
// in this order, which is the order their effects run in.

import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import type { BoardFollow as Follow } from './board-props.ts';
import { layoutColumns } from '../board/columns.ts';
import { widthsAfterDrag } from '../board/widths.ts';
import { useStoredWidths } from './board-stored-widths.ts';
import { fitChipRow, type ChipTier } from '../board/funnel.ts';
import { initialMachine, reduceBoard } from '../board/machine.ts';
import { useUndoKeys } from './board-undo-keys.ts';
import { readView, writeView } from '../board/address.ts';
import type {
  BoardAction,
  BoardContext,
  BoardView,
  ColumnSpec,
  ColumnWidths,
  Layout,
  MachineState,
} from '../board/types.ts';

const FALLBACK_WIDTH = 1200;

type Send = (action: BoardAction) => void;

/** The machine and its dispatch; a step's context is the one for the filters then on. */
export function useBoardMachine<Row>(
  context: (on: readonly string[]) => BoardContext<Row>,
  opening: { readonly address?: string; readonly widths?: ColumnWidths | null },
  follow: Follow & { readonly bar?: HTMLElement | null | undefined },
  card: RefObject<HTMLDivElement | null>,
): { readonly machine: MachineState; readonly dispatch: Send } {
  const [machine, setMachine] = useState<MachineState>(() => {
    const opened = readView(opening.address ?? '', context([]));
    return initialMachine({ ...opened, widths: opening.widths ?? null });
  });
  const dispatch = (action: BoardAction): void => {
    setMachine((current) => reduceBoard(current, action, context(current.view.ids)));
  };
  const revealed = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (follow.hidden === true || follow.reveal === undefined || revealed.current === follow.reveal)
      return;
    revealed.current = follow.reveal;
    setMachine((current) => reduceBoard(current, { type: 'reveal' }, context(current.view.ids)));
  }, [follow.reveal, follow.hidden, context]);
  useStoredWidths(setMachine, machine.view.widths, opening.widths ?? null, follow.onWidths);
  useFollow(machine.view, follow);
  // This board's own: its card, and the page's title row while its bar is there.
  useUndoKeys(setMachine, context, follow.hidden === true, (node) =>
    [card.current, follow.bar].some((own) => own?.contains(node) === true),
  );
  return { machine, dispatch };
}

/**
 * The address follows the view; the first is where it came from. A hidden
 * board writes no address, since the address belongs to the panel showing;
 * it catches up when the board shows again.
 */
function useFollow(view: BoardView, follow: Follow): void {
  const written = useRef(writeView(view));
  const { onAddress } = follow;
  const hidden = follow.hidden === true;
  useEffect(() => {
    if (hidden) return;
    const next = writeView(view);
    if (next === written.current) return;
    written.current = next;
    onAddress?.(next);
  }, [view, onAddress, hidden]);
}

/**
 * The card's width: handed in, else measured as it resizes; a card drawn again is watched anew.
 * The browser tells a card's first size after its layout and before it paints. Watched from the
 * layout effect and drawn at once, the first frame has the card's own columns, never the
 * stand-in width's (#3648). A later size is drawn in React's own time.
 */
export function useMeasuredWidth(
  card: RefObject<HTMLDivElement | null>,
  width: number | undefined,
  drawn: boolean,
): number {
  const [measured, setMeasured] = useState(FALLBACK_WIDTH);
  useLayoutEffect(() => {
    const element = card.current;
    if (width !== undefined || element === null || typeof ResizeObserver === 'undefined') return;
    let first = true;
    const observer = new ResizeObserver(([entry]) => {
      if (entry === undefined) return;
      const next = entry.contentRect.width;
      if (first) flushSync(() => setMeasured(next));
      else setMeasured(next);
      first = false;
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
    };
  }, [card, width, drawn]);
  return width ?? measured;
}

/** The screen's width: handed in, else the window's, followed as it resizes. */
export function useViewport(viewport: number | undefined, fallback: number): number {
  const [width, setWidth] = useState(() =>
    typeof window === 'undefined' ? null : window.innerWidth,
  );
  useEffect(() => {
    if (viewport !== undefined) return;
    const follow = (): void => {
      setWidth(window.innerWidth);
    };
    follow();
    window.addEventListener('resize', follow);
    return () => {
      window.removeEventListener('resize', follow);
    };
  }, [viewport]);
  return viewport ?? width ?? fallback;
}

/** A drag in progress: its column and the widths drawn live, null before the first move. */
export interface LiveDrag {
  readonly key: string;
  readonly widths: ColumnWidths | null;
}

/**
 * The table's layout and its grips. A drag draws its widths live and is one
 * history step when its pointer lets go, and no other finger takes it over; a
 * cancelled one leaves nothing behind. An arrow step is one history step at once.
 */
export function useColumnDrag<Row>(
  columns: readonly ColumnSpec<Row>[],
  room: { readonly viewport: number; readonly available: number },
  widths: ColumnWidths | null,
  dispatch: Send,
) {
  const [live, setLive] = useState<LiveDrag | null>(null);
  const layout = layoutColumns(columns, room, live?.widths ?? widths);
  const endDrag = useRef<(() => void) | null>(null);
  const dragPointer = useRef<number | null>(null);
  useEffect(
    () => () => {
      endDrag.current?.();
    },
    [],
  );
  const start = (key: string, startX: number, pointerId: number): void => {
    if (endDrag.current !== null && dragPointer.current !== pointerId) return;
    endDrag.current?.();
    dragPointer.current = pointerId;
    const drag = { key, startX, pointerId, columns, from: layout, previous: widths };
    endDrag.current = followPointer(drag, { setLive, endDrag, dispatch });
  };
  const nudge = (key: string, dx: number): void => {
    const next = widthsAfterDrag(columns, layout, widths, key, dx);
    if (next !== null) dispatch({ type: 'resize', key, widths: next });
  };
  return { layout, live, start, nudge };
}

/**
 * Follows one drag's pointer until it lets go or is cancelled; answers the
 * cancel. Another pointer's moves and release are not this drag's.
 */
function followPointer<Row>(
  drag: {
    readonly key: string;
    readonly startX: number;
    readonly pointerId: number;
    readonly columns: readonly ColumnSpec<Row>[];
    readonly from: Layout;
    readonly previous: ColumnWidths | null;
  },
  to: {
    readonly setLive: (live: LiveDrag | null) => void;
    readonly endDrag: RefObject<(() => void) | null>;
    readonly dispatch: Send;
  },
): () => void {
  const { key } = drag;
  let latest: ColumnWidths | null = null;
  const move = (event: PointerEvent): void => {
    if (event.pointerId !== drag.pointerId) return;
    latest = widthsAfterDrag(
      drag.columns,
      drag.from,
      drag.previous,
      key,
      event.clientX - drag.startX,
    );
    to.setLive({ key, widths: latest });
  };
  const stop = (keep: boolean): void => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    window.removeEventListener('pointercancel', cancel);
    to.endDrag.current = null;
    to.setLive(null);
    if (keep && latest !== null) to.dispatch({ type: 'resize', key, widths: latest });
  };
  const up = (event: PointerEvent): void => {
    if (event.pointerId === drag.pointerId) stop(true);
  };
  const cancel = (event?: PointerEvent): void => {
    if (event === undefined || event.pointerId === drag.pointerId) stop(false);
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', cancel);
  to.setLive({ key, widths: null });
  return cancel;
}

/** The funnel menu's own state (MP-5-7): never the view's, since it narrows controls. */
export interface MenuState {
  readonly open: boolean;
  readonly q: string;
  readonly all: boolean;
}

/** The funnel menu: open, its "Find a filter…" text and Show all; a press outside closes it. */
export function useFunnelMenu() {
  const [menu, setMenu] = useState<MenuState>({ open: false, q: '', all: false });
  const funnel = useRef<HTMLButtonElement>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const find = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!menu.open) return;
    find.current?.focus();
    const onDown = (event: Event): void => {
      const target = event.target;
      if (target instanceof Node && wrap.current?.contains(target) === true) return;
      setMenu((current) => ({ ...current, open: false }));
    };
    document.addEventListener('pointerdown', onDown);
    return () => {
      document.removeEventListener('pointerdown', onDown);
    };
  }, [menu.open]);
  return { menu, setMenu, funnel, wrap, find };
}

/**
 * The chip row fits by its ladder after every draw, and its height is
 * published as `--catbar-h` for the heads' sticky offset. Both write the row's
 * own element and never its width, so nothing here can move what it measured.
 */
export function useChipRowFit(
  chipRow: RefObject<HTMLDivElement | null>,
  card: RefObject<HTMLDivElement | null>,
): void {
  useLayoutEffect(() => {
    const row = chipRow.current;
    const root = card.current;
    if (row === null || root === null) return;
    const apply = (tier: ChipTier): void => {
      row.dataset['tier'] = String(tier);
      if (typeof tier === 'number') row.style.setProperty('--catw', `${String(tier)}px`);
      else row.style.removeProperty('--catw');
    };
    const chips = row.querySelectorAll('.cbd__preset');
    const first = row.firstElementChild;
    const last = chips.item(chips.length - 1);
    if (first === null || chips.length === 0) apply('words');
    else {
      apply(
        fitChipRow((tier) => {
          apply(tier);
          return last.getBoundingClientRect().top < first.getBoundingClientRect().bottom;
        }),
      );
    }
    const height = `${String(Math.round(row.getBoundingClientRect().height))}px`;
    if (root.style.getPropertyValue('--catbar-h') !== height) {
      root.style.setProperty('--catbar-h', height);
    }
  });
}
