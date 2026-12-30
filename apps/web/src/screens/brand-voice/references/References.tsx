// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useRef, useState, type ReactElement } from 'react';
import { Banner, Button, Card } from '@launchastro/ui';
import { tabOwnerGeneration } from '../../../session/token.ts';
import type { ReferencesApi, ReferenceSummary, UploadsState } from './api.ts';
import { CheckWords } from './checking.tsx';
import type { DownloadPresses } from './download-presses.tsx';
import { ReadOnlyNotes, ReferenceNotesFields } from './notes.tsx';
import { CardProblem, type FileAction, type FileFailure } from './problem.tsx';
import {
  fileWords,
  finishUpload,
  nextUploadAttempt,
  referenceNeedsRefresh,
  uploadFailure,
  type UploadAttempt,
  type UploadControls,
  type UploadStatus,
} from './upload.ts';
import { useReferenceNotes } from './use-notes.ts';
/* oxlint-disable max-lines-per-function -- one file card keeps its confirmation and asynchronous actions beside its controls */

export interface ReferenceListProps extends UploadControls {
  readonly references: readonly ReferenceSummary[];
  readonly api: ReferencesApi;
  readonly editable: boolean;
  readonly storage: Storage | null;
  readonly storageKey: string;
  readonly ownerKey: string;
  readonly onChanged: () => void;
  readonly presses?: DownloadPresses;
  readonly onResume?: (reference: ReferenceSummary) => void;
  readonly onChooseAnother?: () => void;
  readonly uploads?: UploadsState;
  readonly resumeId?: string | null;
  readonly availableDuringUpload?: ReadonlySet<string> | null;
}

function ReferenceCard(
  props: ReferenceListProps & { readonly reference: ReferenceSummary },
): ReactElement {
  const { api, reference, onStatus } = props;
  const pending = reference.status === 'pending';
  const removing = reference.status === 'removing';
  const refused = reference.status === 'refused';
  const editableNotes = props.editable && !removing && !refused && reference.status !== 'unknown';
  const notes = useReferenceNotes({
    referenceId: reference.referenceId,
    ownerKey: props.ownerKey,
    storage: props.storage,
    storageKey: props.storageKey,
    notes: reference,
    enabled: editableNotes,
    newOperationId: props.newOperationId,
    save: async (field, value, operationId) => {
      const result = await api.annotate(reference.referenceId, field, value, operationId);
      if (owned() && referenceNeedsRefresh(result)) props.onChanged();
      return result;
    },
  });
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState<FileAction | null>(null);
  const [failure, setFailure] = useState<FileFailure | null>(null);
  const uploadStatus = props.uploadStatus?.get(reference.referenceId);
  const disabled =
    busy !== null ||
    uploadStatus === 'busy' ||
    (pending &&
      (props.refreshing === true ||
        props.availableDuringUpload?.has(reference.referenceId) === false));
  const outcome = props.uploadStatus ? uploadStatus : failure;
  const unavailable = pending && outcome === 'unavailable';
  const uploadProblem =
    pending &&
    (outcome === 'denied' || outcome === 'rejected' || (unavailable && failure === outcome))
      ? outcome
      : null;
  const stopped = unavailable || outcome === 'rejected' || uploadStatus === 'closed';
  const canFinish = props.editable && pending && !stopped;
  const canRetry =
    failure === 'finish' ? canFinish : failure === 'remove' || failure === 'download';
  const status = {
    ready: 'Ready',
    pending: unavailable ? 'Upload not finished · Uploads are off' : 'Upload not finished',
    waiting: 'Being checked',
    refused: 'Not accepted',
    removing: 'Removing',
    unknown: 'Reload to see its state',
  }[reference.status];
  const removeId = useRef<string | null>(null);
  const finish = useRef<UploadAttempt | null>(null);
  const alive = useRef(true);
  const generation = useRef(tabOwnerGeneration());
  const sameOwner = () => generation.current === tabOwnerGeneration();
  const owned = () => alive.current && sameOwner();
  const downloadStands = () => owned() || (sameOwner() && props.presses?.stands() === true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const action = async (kind: FileAction): Promise<void> => {
    if (disabled || !owned()) return;
    let finishStatus: UploadStatus | null = null;
    setBusy(kind);
    if (kind === 'finish') onStatus?.(reference.referenceId, 'busy');
    setFailure(null);
    try {
      if (kind === 'download') {
        props.presses?.missed(null);
        const result = await api.signRead(reference.referenceId);
        if (!downloadStands()) return;
        if (referenceNeedsRefresh(result)) {
          if ('refused' in result && result.code === 'REFERENCE_NOT_READY') setFailure('unopened');
          return props.onChanged();
        }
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
        if (!owned()) return;
        let result;
        if (kind === 'remove') {
          removeId.current ??= props.newOperationId();
          result = await api.remove(reference.referenceId, removeId.current);
        } else {
          finish.current =
            props.attemptFor?.(reference.referenceId) ??
            nextUploadAttempt(props.newOperationId, finish.current);
          result = await finishUpload(api, reference.referenceId, finish.current);
        }
        if (!sameOwner()) return;
        const problem = kind === 'finish' && 'refused' in result ? uploadFailure(result) : null;
        // A failed list read can unmount this card while its owner's Finish is in flight.
        if (problem === 'unavailable' || problem === 'rejected' || problem === 'denied') {
          finishStatus = problem;
          if (alive.current && props.resumeId !== reference.referenceId) setFailure(problem);
          if (problem === 'denied' && alive.current) props.onChanged();
          return;
        }
        const settled = 'ok' in result || problem === 'closed';
        if (!alive.current && (kind !== 'finish' || !settled)) return;
        if (kind === 'remove' && 'refused' in result) {
          removeId.current = null;
          setConfirm(false);
          if (result.code === 'MEDIA_STORE_OFF') return setFailure('removal-unavailable');
          if (result.code === 'SCOPE_NOT_GRANTED') setFailure('removal-denied');
          if (result.code === 'STORE_REFUSED' || referenceNeedsRefresh(result))
            return props.onChanged();
        }
        if (!settled) return setFailure(kind);
        if (kind === 'remove') notes.discard();
        else finishStatus = 'closed';
        if (alive.current) setConfirm(false);
        props.onChanged();
      }
    } catch {
      if (owned()) setFailure(kind);
      else if (kind === 'download' && downloadStands())
        props.presses?.missed(reference.originalName);
    } finally {
      if (kind === 'finish' && sameOwner()) onStatus?.(reference.referenceId, finishStatus);
      if (owned()) setBusy(null);
    }
  };
  return (
    <article data-reference={reference.referenceId}>
      <Card title={reference.originalName} sub={`${fileWords(reference)} · ${status}`}>
        <div className="stack">
          <CheckWords reference={reference} />
          {editableNotes ? (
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
            <ReadOnlyNotes notes={reference} />
          )}
          <CardProblem
            failure={failure}
            ready={reference.status === 'ready'}
            uploadProblem={uploadProblem}
            canRetry={canRetry}
          />
          <div className="form__actions">
            {reference.status === 'ready' ? (
              <span data-reference-download>
                <Button disabled={disabled} onClick={() => void action('download')}>
                  Download
                </Button>
              </span>
            ) : canFinish ? (
              <span data-reference-finish>
                <Button disabled={disabled} onClick={() => void action('finish')}>
                  Finish
                </Button>
              </span>
            ) : null}
            {refused && props.editable && props.uploads === 'open' ? (
              <span data-reference-another>
                <Button
                  disabled={disabled || !!props.availableDuringUpload}
                  onClick={props.onChooseAnother}
                >
                  Choose another file
                </Button>
              </span>
            ) : null}
            {canFinish && props.onResume !== undefined && props.uploads !== 'off' ? (
              <Button
                disabled={disabled || !!props.availableDuringUpload}
                onClick={() => props.onResume?.(reference)}
              >
                Resume upload
              </Button>
            ) : null}
            {props.editable ? (
              <span data-reference-remove>
                <Button disabled={disabled} onClick={() => setConfirm(true)}>
                  {removing ? 'Retry removal' : 'Remove'}
                </Button>
              </span>
            ) : null}
          </div>
          {confirm ? (
            <div className="stack" role="group" aria-label="Confirm removal">
              <p>Remove this file and its notes? This cannot be undone.</p>
              <div className="form__actions">
                <span data-reference-confirm>
                  <Button disabled={disabled} onClick={() => void action('remove')}>
                    Remove file
                  </Button>
                </span>
                <Button disabled={disabled} onClick={() => setConfirm(false)}>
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
