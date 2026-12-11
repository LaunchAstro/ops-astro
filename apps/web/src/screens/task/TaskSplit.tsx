// SPDX-License-Identifier: AGPL-3.0-only
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactElement,
  type ReactNode,
} from 'react';
import { EdgeGrip } from '../../../../../packages/ui/src/surfaces/EdgeGrip.tsx';
import type { Layout, LayoutStore } from '../../shell/layout-store.ts';
import './task-split.css';

function useChatPosition() {
  const root = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState({ chromeHeight: 0, chatTop: 0 });
  useLayoutEffect(() => {
    const chrome = root.current?.closest('.main')?.querySelector('.chrome');
    if (chrome === undefined || chrome === null) return;
    const measure = (): void => {
      const chromeHeight = chrome.getBoundingClientRect().height;
      const chatTop = Math.max(chromeHeight, root.current?.getBoundingClientRect().top ?? 0);
      setPosition((previous) =>
        previous.chromeHeight === chromeHeight && previous.chatTop === chatTop
          ? previous
          : { chromeHeight, chatTop },
      );
    };
    measure();
    window.addEventListener('scroll', measure, { passive: true });
    window.addEventListener('resize', measure);
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(chrome);
    if (root.current !== null) observer?.observe(root.current);
    return () => {
      window.removeEventListener('scroll', measure);
      window.removeEventListener('resize', measure);
      observer?.disconnect();
    };
  }, []);
  return { root, ...position };
}

function useSplitWidth(store: LayoutStore | undefined) {
  const [viewport, setViewport] = useState(() => window.innerWidth);
  const [held, setMoving] = useState<{ of: Layout | undefined; width: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  useEffect(() => {
    const resize = (): void => setViewport(window.innerWidth);
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, []);
  const max = Math.max(300, Math.floor(viewport * 0.6));
  const reset = Math.max(300, Math.round(viewport * 0.3));
  const saved = store?.layout['task.chatWidth'];
  const moving = held?.of === store?.layout ? held?.width : undefined;
  const width = Math.min(
    max,
    Math.max(300, moving ?? (typeof saved === 'number' && Number.isFinite(saved) ? saved : reset)),
  );
  const commit = (next: number): void => {
    setMoving(store === undefined ? { of: undefined, width: next } : null);
    store?.save('task.chatWidth', next);
  };
  return { width, max, reset, commit, setMoving, dragging, setDragging };
}

export function TaskSplit(props: {
  readonly task: ReactNode;
  readonly chat: ReactNode;
  readonly binned: boolean;
  readonly store?: LayoutStore | undefined;
}): ReactElement {
  const { root, chromeHeight, chatTop } = useChatPosition();
  const { width, max, reset, commit, setMoving, dragging, setDragging } = useSplitWidth(
    props.store,
  );
  return (
    <div
      ref={root}
      className="dsplit"
      data-task-state={props.binned ? 'binned' : 'active'}
      data-dragging={dragging || undefined}
      style={
        {
          '--chat-w': `${width}px`,
          '--task-chrome-h': `${chromeHeight}px`,
          '--task-chat-top': `${chatTop}px`,
        } as CSSProperties
      }
    >
      <section className="dsplit__task dtp" aria-label="Task">
        {props.task}
      </section>
      <aside className="dsplit__chat dtp" aria-label="Task time and conversation">
        <div className="dsplit__edge" onDoubleClick={() => commit(reset)}>
          <EdgeGrip
            edge="left"
            className="dpanel__grip"
            label="Resize task conversation"
            value={width}
            min={300}
            max={max}
            reset={reset}
            per={1}
            onDragging={setDragging}
            onChange={(next) => setMoving({ of: props.store?.layout, width: next })}
            onCommit={commit}
          />
        </div>
        <div className="dchat__body" inert={props.binned}>
          {props.chat}
        </div>
      </aside>
    </div>
  );
}
