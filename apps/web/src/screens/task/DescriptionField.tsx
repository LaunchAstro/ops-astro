// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useLayoutEffect, useRef, useState, type ReactElement } from 'react';
import { Button, RichTextEditorLazy, RichTextView } from '@launchastro/ui';
import type { OperationsClient } from '../../operations/client.ts';
import { submitEdit } from '../../records/submit.ts';
import { settle } from '../../records/use-command.ts';
import { useReportWrite } from '../../records/page-writes.ts';
import { holding, useHeldOperations, useHoldTaskRead } from './held-operations.ts';

export interface TextFieldProps {
  readonly client: OperationsClient;
  readonly recordId: string;
  /** The task revision that supplied this value. */
  readonly revision: number;
  readonly value: string | null;
  readonly onSaved: () => void;
}

/** The revision belongs to the edit it started, including an uncertain retry. */
function useDescriptionSave(
  props: TextFieldProps,
  done: (value: string, revision: number) => void,
) {
  const [busy, setBusy] = useState(false);
  const mounted = useRef(true);
  const held = useHeldOperations();
  useReportWrite(busy);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  return async (markdown: string): Promise<void> => {
    const request = {
      command: 'task.update' as const,
      recordId: props.recordId,
      expectedRevision: props.revision,
      fields: { description: markdown.trim() === '' ? null : markdown },
    };
    const attempt = holding(held, request.command, request, () => props.client.newOperationId());
    setBusy(true);
    try {
      const answer = settle(
        await submitEdit(props.client, { ...request, operationId: attempt.id }),
      );
      attempt.settle(answer.kind);
      if (answer.kind !== 'ok') throw new Error(answer.because);
      if (mounted.current) {
        done(markdown, answer.value.revision);
        props.onSaved();
      }
    } finally {
      if (mounted.current) setBusy(false);
    }
  };
}

export function DescriptionField(props: TextFieldProps): ReactElement {
  return <OwnedDescriptionField key={props.recordId} {...props} />;
}

/** Remount to discard undo history and restart a cancelled lazy load. */
function useDescriptionReset(showEditor: boolean) {
  const [editorKey, setEditorKey] = useState(0);
  const heading = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (editorKey > 0) heading.current?.querySelector('button')?.focus();
  }, [editorKey]);
  useEffect(() => {
    if (!showEditor) setEditorKey(0);
  }, [showEditor]);
  return { editorKey, heading, reset: () => setEditorKey((key) => key + 1) };
}

function OwnedDescriptionField(props: TextFieldProps): ReactElement {
  const [accepted, setAccepted] = useState({ value: props.value ?? '', revision: props.revision });
  const [base, setBase] = useState<typeof accepted>();
  const editing = base !== undefined;
  if (!editing && props.revision > accepted.revision)
    setAccepted({ value: props.value ?? '', revision: props.revision });
  useHoldTaskRead(editing);
  const save = useDescriptionSave(
    { ...props, revision: (base ?? accepted).revision },
    (value, revision) => {
      setAccepted({ value, revision });
      setBase(undefined);
    },
  );
  const empty = accepted.value.trim() === '';
  const showEditor = editing || empty;
  const { editorKey, heading, reset } = useDescriptionReset(showEditor);
  if (showEditor)
    return (
      <RichTextEditorLazy
        key={editorKey}
        focusOnMount={editorKey > 0}
        value={base?.value ?? ''}
        surface="description"
        ariaLabel="Description"
        onSave={save}
        onDraftChange={(_, { dirty }) => {
          // An untouched empty box must follow newer task revisions without holding the page.
          if (empty) setBase(dirty ? accepted : undefined);
        }}
        onCancel={() => {
          setBase(undefined);
          reset();
        }}
      />
    );
  return (
    <div className="field" data-writing="description">
      <div ref={heading} className="sb__sh">
        <span className="tf__k">Description</span>
        <Button variant="text" onClick={() => setBase(accepted)}>
          Edit description
        </Button>
      </div>
      <RichTextView source={accepted.value} audience="team" />
    </div>
  );
}
