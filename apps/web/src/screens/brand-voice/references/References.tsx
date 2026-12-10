// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useRef, useState, type ReactElement } from 'react';
import { Banner, Button, Card } from '@launchastro/ui';
import { tabOwnerGeneration } from '../../../session/token.ts';
import type { ReferencesApi, ReferenceSummary } from './api.ts';
import { ReferenceNotesFields, noteLabels, type NoteField } from './notes.tsx';
import { useReferenceNotes } from './use-notes.ts';
/* oxlint-disable max-lines-per-function -- one file card keeps its confirmation and asynchronous actions beside its controls */

export interface ReferenceListProps {
  readonly references: readonly ReferenceSummary[];
  readonly api: ReferencesApi;
  readonly editable: boolean;
  readonly storage: Storage | null;
  readonly storageKey: string;
  readonly ownerKey: string;
  readonly newOperationId: () => string;
  readonly onChanged: () => void;
  readonly onResume?: (reference: ReferenceSummary) => void;
}
const words = (value: string) => (value === 'partly' ? 'Partly keep' : value.replaceAll('_', ' '));

function ReadOnlyNotes(props: { readonly reference: ReferenceSummary }): ReactElement {
  return (
    <dl className="clbook__answers">
      {(Object.keys(noteLabels) as NoteField[]).map((field) => (
        <div key={field}>
          <dt>{noteLabels[field]}</dt>
          <dd>
            {(['kind', 'direction', 'currentFit'].includes(field)
              ? words(props.reference[field])
              : props.reference[field]) || 'Not set'}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function ReferenceCard(
  props: ReferenceListProps & { readonly reference: ReferenceSummary },
): ReactElement {
  const { api, reference } = props;
  const notes = useReferenceNotes({
    referenceId: reference.referenceId,
    ownerKey: props.ownerKey,
    storage: props.storage,
    storageKey: props.storageKey,
    notes: reference,
    enabled: props.editable,
    newOperationId: props.newOperationId,
    save: (field, value, operationId) =>
      api.annotate(reference.referenceId, field, value, operationId),
  });
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const removeId = useRef<string | null>(null);
  const finishId = useRef<string | null>(null);
  const alive = useRef(true);
  const generation = useRef(tabOwnerGeneration());
  const owned = () => alive.current && generation.current === tabOwnerGeneration();
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  // The keyed card retires its outstanding button answers on departure.
  const action = async (kind: 'download' | 'finish' | 'remove'): Promise<void> => {
    if (busy !== null || !owned()) return;
    setBusy(kind);
    setFailure(null);
    try {
      if (kind === 'download') {
        const result = await api.signRead(reference.referenceId);
        if (!('ok' in result)) throw new Error('Download did not arrive. Try again.');
        const url = new URL(result.value.url);
        if (
          result.value.referenceId !== reference.referenceId ||
          result.value.method !== 'GET' ||
          !['http:', 'https:'].includes(url.protocol) ||
          url.username !== '' ||
          url.password !== '' ||
          !Number.isFinite(Date.parse(result.value.expiresAt)) ||
          Date.parse(result.value.expiresAt) <= Date.now()
        ) {
          throw new Error('The download link could not be checked. Try again.');
        }
        if (!owned()) return;
        const link = document.createElement('a');
        link.href = url.href;
        link.download = reference.originalName;
        link.rel = 'noopener noreferrer';
        link.referrerPolicy = 'no-referrer';
        document.body.append(link);
        link.click();
        link.remove();
      } else {
        if (!props.editable || (kind === 'finish' && !(await notes.flush())))
          throw new Error('Save your notes before continuing. Retry the notes first.');
        const intent = kind === 'remove' ? removeId : finishId;
        intent.current ??= props.newOperationId();
        const result =
          kind === 'remove'
            ? await api.remove(reference.referenceId, intent.current)
            : await api.complete(reference.referenceId, intent.current);
        if (!('ok' in result))
          throw new Error(
            kind === 'remove'
              ? 'The file was not removed. Try again.'
              : 'The file is still pending. Resume the upload or try Finish again.',
          );
        if (!owned()) return;
        if (kind === 'remove') notes.discard();
        setConfirm(false);
        props.onChanged();
      }
    } catch {
      if (owned())
        setFailure('The file could not be updated. Retry the notes or try the action again.');
    } finally {
      if (owned()) setBusy(null);
    }
  };
  return (
    <article data-reference={reference.referenceId}>
      <Card
        title={reference.originalName}
        sub={`${reference.type} · ${String(reference.byteCount)} bytes · ${reference.status === 'ready' ? 'Ready' : 'Pending'}`}
      >
        <div className="stack">
          {props.editable ? (
            <>
              <ReferenceNotesFields
                notes={notes.notes}
                disabled={busy === 'remove'}
                onChange={notes.edit}
              />
              <p role="status">{notes.status}</p>
              {notes.backupFailed ? (
                <Banner tone="bad" lead="Browser backup unavailable.">
                  Keep this page open until the notes save.
                </Banner>
              ) : null}
              {notes.status.startsWith('Not saved') ? (
                <Button onClick={notes.retry}>Retry notes</Button>
              ) : null}
            </>
          ) : (
            <ReadOnlyNotes reference={reference} />
          )}
          {failure === null ? null : (
            <Banner tone="bad" lead="Try again.">
              {failure}
            </Banner>
          )}
          <div className="form__actions">
            {reference.status === 'ready' ? (
              <span data-reference-download>
                <Button disabled={busy !== null} onClick={() => void action('download')}>
                  Download
                </Button>
              </span>
            ) : props.editable ? (
              <span data-reference-finish>
                <Button disabled={busy !== null} onClick={() => void action('finish')}>
                  Finish
                </Button>
              </span>
            ) : null}
            {reference.status === 'pending' && props.editable && props.onResume !== undefined ? (
              <Button disabled={busy !== null} onClick={() => props.onResume?.(reference)}>
                Resume upload
              </Button>
            ) : null}
            {props.editable ? (
              <span data-reference-remove>
                <Button disabled={busy !== null} onClick={() => setConfirm(true)}>
                  Remove
                </Button>
              </span>
            ) : null}
          </div>
          {confirm ? (
            <div className="stack" role="group" aria-label="Confirm removal">
              <p>Remove this file and its notes? This cannot be undone.</p>
              <div className="form__actions">
                <span data-reference-confirm>
                  <Button disabled={busy !== null} onClick={() => void action('remove')}>
                    Remove file
                  </Button>
                </span>
                <Button disabled={busy !== null} onClick={() => setConfirm(false)}>
                  Keep file
                </Button>
              </div>
            </div>
          ) : null}
        </div>
      </Card>
    </article>
  );
}

export function ReferencesList(props: ReferenceListProps): ReactElement {
  return (
    <div className="stack reference-files" data-reference-list>
      {props.references.length === 0 ? (
        <p>No reference files yet.</p>
      ) : (
        props.references.map((reference) => (
          <ReferenceCard
            key={`${props.ownerKey}:${reference.referenceId}`}
            {...props}
            reference={reference}
          />
        ))
      )}
    </div>
  );
}
