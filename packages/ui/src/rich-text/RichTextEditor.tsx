// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useId, useMemo, useRef, useState, type ReactElement } from 'react';
import { getSchema } from '@tiptap/core';
import { EditorContent, useEditor } from '@tiptap/react';
import { Slice } from '@tiptap/pm/model';
import { canonicaliseRichText } from '../../../core-wire/src/index.ts';
import { FieldError } from '../primitives/Absence.tsx';
import { editorDraftMarkdown, parseEditorMarkdown, serialiseEditorMarkdown } from './bridge.ts';
import { richTextExtensions } from './extensions.ts';
import { cleanPastedHTML } from './paste.ts';
import { Toolbar } from './Toolbar.tsx';

export interface RichTextDraftStatus {
  readonly dirty: boolean;
  readonly valid: boolean;
  readonly saving: boolean;
  readonly reason?: string;
}

export interface RichTextEditorProps {
  readonly value: string;
  readonly surface: 'description' | 'docs_page';
  /** Reject a refused save. The host retains its own revision and authority checks. */
  readonly onSave: (markdown: string) => Promise<void>;
  readonly onCancel?: () => void;
  /** Complete current text for local custody; this callback never persists to the server. */
  readonly onDraftChange?: (value: string, status: RichTextDraftStatus) => void;
  /** A host with explicit Save retains unsaved Markdown across editor remounts. */
  readonly onChange?: (markdown: string) => void;
  readonly saveOnBlur?: boolean;
  /** Opt in to focus on mount. Leaving the loading placeholder cancels the request. */
  readonly focusOnMount?: boolean;
  readonly placeholder?: string;
  readonly ariaLabel: string;
}

/** Key by task/page owner, so a different owner never inherits a pending draft. */
// eslint-disable-next-line max-lines-per-function -- save epochs and editor hooks share the mounted owner lifecycle.
export function RichTextEditor(props: RichTextEditorProps): ReactElement {
  const id = useId();
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const latest = useRef(props);
  latest.current = props;
  const mounted = useRef(true);
  const pending = useRef(false);
  const pendingDoc = useRef<ReturnType<typeof parseEditorMarkdown> | null>(null);
  const epoch = useRef(0);
  const pasteRefusal = useRef<string | null>(null);
  const lastDraft = useRef<string | null>(null);
  const actions = useRef({ save: (): void => {}, cancel: (): void => {}, notify: (): void => {} });
  const extensions = useMemo(() => richTextExtensions(props.placeholder, setError), []);
  const initial = useMemo(
    () => parseEditorMarkdown(getSchema(extensions), props.value),
    [extensions],
  );
  const baseline = useRef({ value: props.value, doc: initial, epoch: 0 });
  const attributes = {
    id,
    role: 'textbox',
    'aria-label': props.ariaLabel,
    'aria-multiline': 'true',
    'aria-readonly': String(saving),
    class: 'drt__box md tt__prose',
    'aria-invalid': String(error !== undefined),
    'aria-describedby': error === undefined ? '' : `${id}-error`,
  };
  const editor = useEditor({
    extensions,
    content: initial.toJSON(),
    onUpdate({ editor: changed }) {
      if (latest.current.onChange === undefined) return;
      const markdown = editorDraftMarkdown(changed.state.doc);
      lastDraft.current = markdown;
      latest.current.onChange(markdown);
    },
    editable: !saving,
    immediatelyRender: true,
    editorProps: {
      attributes,
      handleKeyDown(_view, event) {
        if (event.isComposing) return false;
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          actions.current.cancel();
          return true;
        }
        if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
          event.preventDefault();
          event.stopPropagation();
          actions.current.save();
          return true;
        }
        if (event.key.toLowerCase() === 'e' && (event.ctrlKey || event.metaKey)) {
          event.preventDefault();
          return true;
        }
        return false;
      },
      transformPastedHTML(html) {
        pasteRefusal.current = null;
        try {
          return cleanPastedHTML(html);
        } catch (cause) {
          pasteRefusal.current =
            cause instanceof Error ? cause.message : 'This text could not be pasted.';
          setError(pasteRefusal.current);
          return '';
        }
      },
      clipboardTextParser(text, _context, _plain, view) {
        return Slice.maxOpen(parseEditorMarkdown(view.state.schema, text).content);
      },
      handlePaste(view, _event, slice) {
        if (pasteRefusal.current !== null) {
          pasteRefusal.current = null;
          return true;
        }
        const checked = serialiseEditorMarkdown(
          view.state.tr.replaceSelection(slice).doc,
          latest.current.surface,
        );
        if (!checked.ok) {
          setError(checked.reason);
          return true;
        }
        return false;
      },
    },
  });
  actions.current.notify = (): void => {
    if (editor === null || !mounted.current || latest.current.onDraftChange === undefined) return;
    const dirty = !editor.state.doc.eq(baseline.current.doc);
    const value = dirty ? editorDraftMarkdown(editor.state.doc) : baseline.current.value;
    const checked = canonicaliseRichText(value, latest.current.surface);
    latest.current.onDraftChange?.(value, {
      dirty,
      valid: checked.ok,
      saving: pending.current,
      ...(checked.ok ? {} : { reason: checked.reason }),
    });
  };
  useEffect(() => {
    if (editor === null) return;
    if (latest.current.focusOnMount) editor.view.focus();
    baseline.current = { ...baseline.current, doc: editor.state.doc };
    const notify = (): void => actions.current.notify();
    editor.on('update', notify);
    notify();
    return () => {
      editor.off('update', notify);
    };
  }, [editor]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    if (editor === null || props.value === baseline.current.value) return;
    // A host echo acknowledges unsaved typing, not a newly loaded document.
    if (props.onChange !== undefined && props.value === lastDraft.current) return;
    lastDraft.current = null;
    const pristine =
      editor.state.doc.eq(baseline.current.doc) ||
      (pendingDoc.current?.eq(editor.state.doc) ?? false);
    const doc = parseEditorMarkdown(editor.schema, props.value);
    baseline.current = { value: props.value, doc, epoch: ++epoch.current };
    if (pristine) editor.commands.setContent(doc.toJSON(), { emitUpdate: false });
    actions.current.notify();
  }, [props.value, props.onChange, editor]);
  useEffect(() => {
    if (editor === null) return;
    // setOptions also works before EditorContent mounts during a lazy reveal.
    editor.setOptions({ editorProps: { ...editor.options.editorProps, attributes } });
  }, [editor, error, id, props.ariaLabel, saving]);
  actions.current.cancel = (): void => {
    epoch.current++;
    editor?.commands.setContent(baseline.current.doc.toJSON(), { emitUpdate: false });
    setError(undefined);
    actions.current.notify();
    latest.current.onCancel?.();
  };
  actions.current.save = (): void => {
    if (editor === null || pending.current) return;
    if (latest.current.onChange === undefined && editor.state.doc.eq(baseline.current.doc)) return;
    const checked = serialiseEditorMarkdown(editor.state.doc, latest.current.surface);
    if (!checked.ok) {
      setError(checked.reason);
      return;
    }
    const loaded = canonicaliseRichText(baseline.current.value, latest.current.surface);
    if (
      latest.current.onChange === undefined &&
      loaded.ok &&
      loaded.markdown === checked.markdown
    ) {
      baseline.current = { ...baseline.current, doc: editor.state.doc };
      actions.current.notify();
      return;
    }
    const sent = { markdown: checked.markdown, doc: editor.state.doc, epoch: epoch.current };
    pending.current = true;
    pendingDoc.current = sent.doc;
    actions.current.notify();
    editor.setEditable(false, false);
    setSaving(true);
    setError(undefined);
    void (async () => {
      try {
        await latest.current.onSave(sent.markdown);
        if (mounted.current && epoch.current === sent.epoch)
          baseline.current = { value: sent.markdown, doc: sent.doc, epoch: sent.epoch };
      } catch (cause) {
        if (mounted.current && epoch.current === sent.epoch)
          setError(
            cause instanceof Error ? cause.message : 'This text could not be saved. Try again.',
          );
      } finally {
        pending.current = false;
        pendingDoc.current = null;
        actions.current.notify();
        if (mounted.current) {
          editor.setEditable(true, false);
          setSaving(false);
        }
      }
    })();
  };
  return (
    <div
      className="field drt"
      aria-busy={saving}
      data-save-state={saving ? 'saving' : error === undefined ? 'idle' : 'refused'}
      onBlur={(event) => {
        if (
          latest.current.saveOnBlur !== false &&
          !event.currentTarget.contains(event.relatedTarget as Node | null)
        )
          actions.current.save();
      }}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === 'Escape') {
          event.preventDefault();
          actions.current.cancel();
        } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
          event.preventDefault();
          actions.current.save();
        }
      }}
    >
      <span className="tf__k">{props.ariaLabel}</span>
      {editor === null ? null : <Toolbar editor={editor} disabled={saving} />}
      <EditorContent editor={editor} />
      {error === undefined ? null : <FieldError controlId={id} say={error} />}
    </div>
  );
}
