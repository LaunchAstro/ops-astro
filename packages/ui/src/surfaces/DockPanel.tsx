// SPDX-License-Identifier: AGPL-3.0-only
//
// One open panel of the dock: its head (its name, the door to its view's own
// address, one divider, back, forward and its X) over its body. What a press
// or a click inside the body means is the application's; this draws it.

import { PanelToolbar } from './PageToolbar.tsx';
import {
  useLayoutEffect,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from 'react';
import type { MouseEvent } from 'react';
import { Icon, type GlyphName } from '../primitives/Icon.tsx';
import { inAppAddress } from './gesture.ts';

export interface DockPanel {
  readonly id: string;
  /** The panel's name. The head never names the item open inside it. */
  readonly label: string;
  readonly ariaLabel: string;
  /** The address of the view the panel is on, or of its board. */
  readonly door: string;
  /** The door's glyph: its destination's own (DK-09); the in-app arrow when none is named. */
  readonly icon?: GlyphName | undefined;
  /** The door's own glyph and words where they differ from the panel's (the Task panel's briefcase, 50bf). */
  readonly doorIcon?: GlyphName | undefined;
  readonly doorLabel?: string | undefined;
  readonly canBack: boolean;
  readonly canForward: boolean;
  /** Where the last walk of the dock's history puts this panel's scroll, if anywhere. */
  readonly scrollTop?: number | undefined;
  readonly body: ReactNode;
  /** The head's New (DP-02): drawn first in the head, where a panel files something new. */
  readonly onNew?: { readonly label: string; readonly press: () => void } | undefined;
}

/** What a panel hears and hands back: the application decides what each press means. */
export interface DockPanelActs {
  /** Which walk of the history the panels' scrollTop belongs to; each new walk applies it once. */
  readonly restoreWalk?: number;
  /** A panel's body scrolled. */
  readonly onScroll?: (id: string, top: number) => void;
  readonly onClose: (id: string) => void;
  readonly onBack: () => void;
  readonly onForward: () => void;
  readonly onDoor: (href: string) => void;
  /** A click inside a panel's body, which may walk the panel rather than the page. */
  readonly onBodyClick?: (id: string, event: MouseEvent<HTMLDivElement>) => void;
}

export function DockPanelView(props: {
  readonly panel: DockPanel;
  readonly dock: DockPanelActs;
  readonly grip: ReactNode;
}): ReactElement {
  const { panel, dock } = props;
  const body = useRef<HTMLDivElement>(null);
  const [toolbar, setToolbar] = useState<HTMLElement | null>(null);
  const heard = useRestoredScroll(body, dock.restoreWalk, panel.scrollTop);
  return (
    <PanelToolbar.Provider value={toolbar}>
      <section className="dpanel" data-panel-id={panel.id} aria-label={panel.ariaLabel}>
        {props.grip}
        <DockPanelHead panel={panel} dock={dock} setToolbar={setToolbar} />
        {/* A click here is heard, not handled: the application decides whether
          a link walks the panel. Keyboard activation of a link is a click. */}
        {/* oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions */}
        <div
          ref={body}
          className="dpanel__body"
          onClick={(event) => {
            dock.onBodyClick?.(panel.id, event);
          }}
          onScroll={(event) => {
            heard(event.currentTarget.scrollTop);
            dock.onScroll?.(panel.id, event.currentTarget.scrollTop);
          }}
        >
          {panel.body}
        </div>
      </section>
    </PanelToolbar.Provider>
  );
}

/**
 * A walk of the history puts the panel's scroll back, once per walk. While the
 * body is too short to reach it, as when the panel's read lands after the
 * walk, it is put back again each time the content changes, until it is
 * reached or the person scrolls. Returns what the body's scroll tells it.
 */
function useRestoredScroll(
  body: RefObject<HTMLDivElement | null>,
  walk: number | undefined,
  top: number | undefined,
): (at: number) => void {
  const reaching = useRef<{ readonly placed: number; readonly stop: () => void } | null>(null);
  useLayoutEffect(() => {
    const element = body.current;
    if (top === undefined || element === null) return;
    const grows = new MutationObserver(() => {
      put();
    });
    const stop = (): void => {
      grows.disconnect();
      reaching.current = null;
    };
    const put = (): void => {
      element.scrollTop = top;
      if (element.scrollTop >= top) stop();
      else reaching.current = { placed: element.scrollTop, stop };
    };
    grows.observe(element, { childList: true, subtree: true, characterData: true });
    put();
    return stop;
  }, [body, walk, top]);
  // A scroll to anywhere but where the restoration put it is the person's own.
  return (at) => {
    if (reaching.current !== null && at !== reaching.current.placed) reaching.current.stop();
  };
}

function DockPanelHead(props: {
  readonly setToolbar: (element: HTMLElement | null) => void;
  readonly panel: DockPanel;
  readonly dock: DockPanelActs;
}): ReactElement {
  const { panel, dock } = props;
  return (
    <header className="dpanel__head">
      <h2 className="dpanel__name">
        <Icon name={panel.icon ?? 'list-check'} size="sm" />
        {panel.label}
      </h2>
      <div className="dpanel__acts">
        <span className="dpanel__extra" ref={props.setToolbar} />
        <PanelNew action={panel.onNew} />
        <a
          className="dpanel__btn"
          data-act="door"
          href={panel.door}
          aria-label={panel.doorLabel ?? `Open ${panel.label} as a page`}
          title={panel.doorLabel}
          onClick={(event) => {
            if (inAppAddress(event) === null) return;
            event.preventDefault();
            dock.onDoor(panel.door);
          }}
        >
          <Icon name={panel.doorIcon ?? panel.icon ?? 'arrow-small-right'} />
        </a>
        <span className="dpanel__div" aria-hidden="true" />
        <HistoryButton act="back" able={panel.canBack} onPress={dock.onBack} />
        <HistoryButton act="forward" able={panel.canForward} onPress={dock.onForward} />
        <button
          className="dpanel__btn dpanel__x"
          type="button"
          data-act="close"
          aria-label={`Close ${panel.label}`}
          onClick={() => {
            dock.onClose(panel.id);
          }}
        >
          <Icon name="cross-small" />
        </button>
      </div>
    </header>
  );
}

export function HistoryButton(props: {
  readonly act: 'back' | 'forward';
  readonly able: boolean;
  readonly onPress: () => void;
}): ReactElement {
  const label = props.act === 'back' ? 'Back, where the dock was' : 'Forward, where the dock was';
  // Disabled but never hidden, and still focusable, so the head keeps its shape
  // and a keyboard user can learn the control is there.
  return (
    <button
      className="dpanel__btn"
      type="button"
      data-act={props.act}
      aria-label={label}
      aria-disabled={!props.able}
      onClick={() => {
        if (props.able) props.onPress();
      }}
    >
      <Icon name={props.act === 'back' ? 'angle-small-left' : 'angle-small-right'} />
    </button>
  );
}

function PanelNew({ action }: { readonly action: DockPanel['onNew'] }): ReactElement | null {
  if (action === undefined) return null;
  return (
    <button
      className="dpanel__btn"
      type="button"
      data-act="new"
      aria-label={action.label}
      onClick={action.press}
    >
      <Icon name="plus" />
    </button>
  );
}
