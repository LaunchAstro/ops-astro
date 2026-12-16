// SPDX-License-Identifier: AGPL-3.0-only
// Docs owns draft custody and versioned writes; the shared editor owns formatting.

import { useRef, useState, type Dispatch, type ReactElement, type SetStateAction } from 'react';
import { RichTextEditorLazy } from '@launchastro/ui';
import { canonicaliseRichText } from '../../../../../packages/core-wire/src/index.ts';
import type { DocsSend } from './docs-write.ts';

/** The server's words for the last refused press, Save and Cancel. */
export function SendRow(props: {
  readonly words: string | null;
  readonly busy: boolean;
  readonly label: string;
  readonly onSave?: () => void;
  readonly onCancel: () => void;
}): ReactElement {
  const submit = props.onSave === undefined;
  return (
    <>
      {props.words === null ? null : (
        <p className="field__error" role="alert" data-docs-refusal="">
          {props.words}
        </p>
      )}
      <div className="row">
        <button
          className="btn btn--primary"
          type={submit ? 'submit' : 'button'}
          data-docs-act={submit ? 'send' : 'save'}
          disabled={props.busy}
          onClick={props.onSave}
        >
          {props.busy ? 'Sending…' : props.label}
        </button>
        <button className="btn" type="button" data-docs-act="cancel" onClick={props.onCancel}>
          Cancel
        </button>
      </div>
    </>
  );
}

/**
 * The page being edited: which opening of the editor this is, the version it was opened at, the
 * words so far, a refusal's words. A save's answer touches only the opening it was sent from, so
 * a draft cancelled and opened again is a new one, whatever its words (S2527-4).
 */
export interface Draft {
  readonly opened: string;
  readonly pageId: string;
  readonly version: number;
  readonly text: string;
  readonly words: string | null;
}

/** The screen's draft and its setter, which outlive every re-read of the page. */
export interface Drafting {
  readonly draft: Draft | null;
  readonly set: Dispatch<SetStateAction<Draft | null>>;
}

/** After a save of `sent`: closed when the draft still says it, else kept on the version made. */
function afterSave(current: Draft | null, sent: Draft, version: unknown): Draft | null {
  if (current?.opened !== sent.opened) return current;
  if (current.text === sent.text) return null;
  return typeof version === 'number' ? { ...current, version, words: null } : current;
}

interface PageEditorProps {
  readonly draft: Draft;
  readonly set: Drafting['set'];
  readonly send: DocsSend;
  readonly onSaved: () => void;
}

function usePageSave(props: PageEditorProps) {
  const { draft, set, send } = props;
  const { pageId } = draft;
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const save = async (text: string = draft.text): Promise<string | undefined> => {
    if (pending.current) return undefined;
    const checked = canonicaliseRichText(text, 'docs_page');
    if (!checked.ok) {
      set((current) =>
        current?.opened === draft.opened ? { ...current, words: checked.reason } : current,
      );
      return checked.reason;
    }
    pending.current = true;
    setBusy(true);
    const answer = await send(`save:${pageId}`, 'docs.update_page', {
      pageId,
      expectedVersion: draft.version,
      body: checked.markdown,
    });
    pending.current = false;
    setBusy(false);
    if (answer.kind === 'done') {
      set((current) => afterSave(current, draft, answer.detail['version']));
      props.onSaved();
    }
    if (answer.kind === 'refused') {
      const { words } = answer;
      set((current) => (current?.opened === draft.opened ? { ...current, words } : current));
      return words;
    }
    return undefined;
  };
  return { busy, save };
}

export function PageEditor(props: PageEditorProps): ReactElement {
  const { draft, set } = props;
  const { busy, save } = usePageSave(props);
  return (
    <div className="stack" data-docs-editor="">
      <RichTextEditorLazy
        key={draft.opened}
        value={draft.text}
        surface="docs_page"
        ariaLabel="Document"
        saveOnBlur={false}
        onChange={(text) =>
          set((current) => (current?.opened === draft.opened ? { ...current, text } : current))
        }
        onSave={async (text) => {
          const words = await save(text);
          if (words !== undefined) throw new Error(words);
        }}
        onCancel={() => set(null)}
      />
      <SendRow
        words={draft.words}
        busy={busy}
        label="Save"
        onSave={() => void save()}
        onCancel={() => set(null)}
      />
    </div>
  );
}
