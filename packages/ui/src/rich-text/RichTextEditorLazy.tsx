// SPDX-License-Identifier: AGPL-3.0-only
import { lazy, Suspense, useState, type ReactElement } from 'react';
import type { RichTextEditorProps } from './RichTextEditor.tsx';
import { RichTextView } from './RichTextView.tsx';

const Editor = lazy(async () => {
  const module = await import('./RichTextEditor.tsx');
  return { default: module.RichTextEditor };
});

/** Mount when editing starts, keyed by task/page owner to keep drafts scoped. */
export function RichTextEditorLazy(props: RichTextEditorProps): ReactElement {
  const [cancelled, setCancelled] = useState(false);
  const [focusOnMount, setFocusOnMount] = useState(props.focusOnMount === true);
  const fallback = (
    <div
      ref={(node) => {
        if (focusOnMount) node?.focus();
      }}
      onBlur={() => setFocusOnMount(false)}
      tabIndex={0}
      aria-label={props.ariaLabel}
      aria-busy={!cancelled}
      data-rich-text-loading=""
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          setCancelled(true);
          props.onCancel?.();
        }
      }}
    >
      <RichTextView source={props.value} audience="team" />
    </div>
  );
  return cancelled ? (
    fallback
  ) : (
    <Suspense fallback={fallback}>
      <Editor {...props} focusOnMount={focusOnMount} />
    </Suspense>
  );
}
