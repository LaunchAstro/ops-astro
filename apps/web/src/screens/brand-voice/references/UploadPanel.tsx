// SPDX-License-Identifier: AGPL-3.0-only
import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react';
import { Banner, Button, Card, Meter } from '@launchastro/ui';
import { tabOwnerGeneration } from '../../../session/token.ts';
import type { ReferencesApi, ReferenceSummary, UploadsState } from './api.ts';
import {
  REFERENCE_TYPES,
  nextUploadAttempt,
  uploadMessages,
  uploadReference,
  uploadRefusal,
  type UploadAttempt,
  type UploadControls,
  type UploadFailure,
  type UploadStatus,
} from './upload.ts';
/* oxlint-disable max-lines-per-function -- the upload form and the lifetime of its one attempt stay together */

const needsAccessCheck = (kind?: UploadFailure) => kind === 'denied' || kind === 'missing';

export function UploadPanel(
  props: UploadControls & {
    readonly api: ReferencesApi;
    readonly references?: readonly ReferenceSummary[] | null;
    readonly resume: ReferenceSummary | null;
    readonly uploads?: UploadsState;
    /** Set while a refused file's "Choose another file" waits for this panel's own control. */
    readonly focusAsked?: boolean;
    readonly onFocused?: () => void;
    readonly onUploading?: (otherFiles: ReadonlySet<string> | null) => void;
    readonly keepAttempt?: (attempt: UploadAttempt) => void;
    readonly onAbandon?: (referenceId: string | undefined) => void;
    readonly onChanged: () => void;
    readonly onDone: () => void;
  },
): ReactElement | null {
  const [file, setFile] = useState<File | null>(null);
  const [startedId, setStartedId] = useState<string>();
  const [listedId, setListedId] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(0);
  const [failure, setFailure] = useState<{
    kind: UploadFailure;
    attempt: UploadAttempt;
    otherFiles: ReadonlySet<string>;
    replacement?: File;
  } | null>(null);
  const referenceId =
    failure?.attempt.handle?.referenceId ?? startedId ?? listedId ?? props.resume?.referenceId;
  const findFile = (id: string | undefined) =>
    props.references?.find((row) => row.referenceId === id);
  const cardStatus = (row: ReferenceSummary): UploadStatus | undefined =>
    row.status === 'pending' ? props.uploadStatus?.get(row.referenceId) : 'closed';
  const listed = findFile(referenceId);
  const retired = (listedId !== undefined || listed !== undefined) && listed?.status !== 'pending';
  const status = referenceId === undefined ? undefined : props.uploadStatus?.get(referenceId);
  const kind = failure?.kind;
  const waiting =
    props.references === null ||
    props.refreshing ||
    retired ||
    status === 'closed' ||
    kind === 'closed';
  const problem =
    status === 'unavailable' || status === 'rejected'
      ? status
      : busy || (waiting && !needsAccessCheck(kind))
        ? undefined
        : kind;
  const retry = problem === 'interrupted' || (problem === 'denied' && listed?.status === 'pending');
  const pending = props.resume === null && retry;
  const checkStart =
    pending &&
    referenceId === undefined &&
    props.references?.some((row) => {
      if (failure?.otherFiles.has(row.referenceId)) return false;
      const outcome = cardStatus(row);
      return outcome === 'closed' || outcome === 'unavailable' || outcome === 'rejected';
    });
  const replacement = pending ? failure?.replacement : undefined;
  const retryLabel = replacement ? 'Retry original upload' : 'Retry upload';
  const blocked = problem !== undefined && !retry;
  const resumeBlocked = blocked && props.resume !== null;
  const refused = file === null ? null : uploadRefusal(file, props.resume);
  const message = problem === undefined ? refused : uploadMessages[problem];
  const shownOnCard =
    listed && (problem === 'rejected' || (status === 'denied' && retry && !replacement));
  const canUpload = file !== null && refused === null && !blocked && !waiting && status !== 'busy';
  const controller = useRef<AbortController | null>(null);
  const input = useRef<HTMLInputElement | null>(null);
  const generation = useRef(tabOwnerGeneration());
  const alive = useRef(true);
  const owned = () => alive.current && generation.current === tabOwnerGeneration();
  const { onStatus, onUploading, focusAsked, onFocused } = props;
  useEffect(() => {
    if (!focusAsked) return;
    input.current?.focus();
    onFocused?.();
  }, [focusAsked, onFocused]);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      controller.current?.abort();
      onUploading?.(null);
    };
  }, [onUploading]);
  const selectFile = useCallback(
    (selected: File | null, resume?: ReferenceSummary | null): void => {
      if (controller.current) {
        controller.current.abort();
        controller.current = null;
        setBusy(false);
        onUploading?.(null);
      }
      setFile(selected);
      setStartedId(undefined);
      setListedId(
        selected && resume && uploadRefusal(selected, resume) === null
          ? resume.referenceId
          : undefined,
      );
      setSent(0);
      setFailure(null);
      if (selected === null && input.current !== null) input.current.value = '';
    },
    [onUploading],
  );
  useEffect(() => {
    if (props.references === null || props.refreshing || props.resume || !file) return;
    if (kind === 'closed' || retired) selectFile(null);
    else if (listed) setListedId(listed.referenceId);
  }, [listed, file, props.references, props.refreshing, props.resume, selectFile, kind, retired]);
  const replaceFile = (selected: File | null): void => {
    selectFile(selected, props.resume);
    props.onAbandon?.(referenceId);
  };
  const showFiles = (): void => {
    selectFile(null);
    props.onDone();
    props.onChanged();
  };
  const run = async (): Promise<void> => {
    if (!canUpload || busy || controller.current !== null || !owned()) return;
    setBusy(true);
    if (status === 'denied' && referenceId !== undefined) onStatus?.(referenceId, null);
    // A new file can appear in the list before its start reply identifies it.
    const otherFiles =
      failure?.otherFiles ??
      new Set(props.references?.map((row) => row.referenceId).filter((id) => id !== referenceId));
    onUploading?.(otherFiles);
    controller.current = new AbortController();
    const { signal } = controller.current;
    let attempt =
      (listed && props.attemptFor?.(listed.referenceId, failure?.attempt)) ??
      nextUploadAttempt(props.newOperationId, failure?.attempt);
    const outcome = await uploadReference({
      file,
      resume: props.resume,
      api: props.api,
      attempt,
      onStarted: (id) => {
        setStartedId(id);
        const row = findFile(id);
        if (!row) return attempt;
        const current = cardStatus(row);
        if (current) return current === 'busy' ? 'interrupted' : current;
        attempt = props.attemptFor?.(id, attempt) ?? attempt;
        return attempt;
      },
      fetch: globalThis.fetch,
      signal,
      isCurrent: owned,
      onProgress: setSent,
    }).catch((): UploadFailure => 'interrupted');
    if (signal.aborted || !owned()) return;
    controller.current = null;
    setBusy(false);
    onUploading?.(null);
    const id = attempt.handle?.referenceId ?? props.resume?.referenceId;
    if (outcome === 'uploaded') {
      if (id !== undefined) onStatus?.(id, 'closed');
      showFiles();
      return;
    }
    setFailure({ kind: outcome, attempt, otherFiles });
    if (needsAccessCheck(outcome)) return props.onChanged();
    if (outcome === 'archived' || outcome === 'paused') return;
    if (outcome === 'interrupted') {
      if (!findFile(id) || attempt.completion === 'sent') props.keepAttempt?.(attempt);
      return;
    }
    if (id !== undefined) onStatus?.(id, outcome);
    if (outcome === 'closed' || (id !== undefined && props.resume === null)) props.onChanged();
  };
  if (props.references === null && file === null) return null;
  const uploads = props.uploads ?? 'open';
  // A file that was begun can still be finished while new ones are held.
  if (uploads !== 'open' && file === null && props.resume === null)
    return (
      <Card title="Add reference files">
        <p data-uploads={uploads}>
          {uploadMessages[uploads === 'paused' ? 'paused' : 'unavailable']}
        </p>
      </Card>
    );
  return (
    <Card
      title={props.resume === null ? 'Add reference files' : `Resume ${props.resume.originalName}`}
    >
      <div className="stack">
        <p>
          Share writing, visuals, brand assets or outside inspiration. Each file can be up to 25 MB.
          PDF, JPEG, PNG, WebP, text, Markdown, Word and PowerPoint are accepted.
        </p>
        <label className="field">
          <span className="field__label">
            {props.resume === null ? 'Choose a file' : 'Choose the same file again'}
          </span>
          <input
            ref={input}
            className="tf"
            type="file"
            accept={REFERENCE_TYPES.join(',')}
            disabled={busy || resumeBlocked || waiting}
            onChange={(event) => {
              const selected = event.target.files?.[0];
              if (pending && failure && selected && selected.name === file?.name)
                setFailure({ ...failure, replacement: selected });
              else replaceFile(selected ?? null);
            }}
          />
        </label>
        {file === null ? null : (
          <>
            <p>{file.name}</p>
            {blocked || waiting ? null : (
              <Meter label="Upload progress" value={sent} max={file.size || 1} />
            )}
          </>
        )}
        {message === null || shownOnCard ? null : (
          <Banner tone="bad" lead={checkStart ? 'Upload unconfirmed.' : 'Not uploaded.'}>
            {replacement
              ? 'The files have the same name. Continue with the original file or use the selected file for a separate upload.'
              : checkStart
                ? 'Check whether this file still needs uploading before sending more data.'
                : message}
          </Banner>
        )}
        <div className="form__actions">
          {blocked ? (
            file !== null && (
              <Button
                disabled={busy}
                onClick={() => {
                  selectFile(null);
                  if (resumeBlocked) props.onDone();
                }}
              >
                Clear file
              </Button>
            )
          ) : (
            <Button
              variant="primary"
              disabled={!canUpload}
              busy={busy ? 'Uploading' : undefined}
              onClick={() => void run()}
            >
              {checkStart ? 'Check and resume' : retry ? retryLabel : 'Upload'}
            </Button>
          )}
          {replacement ? (
            <Button onClick={() => replaceFile(replacement)}>Use selected file</Button>
          ) : null}
          {props.resume === null ? null : (
            <Button
              disabled={busy || status === 'busy'}
              onClick={() => {
                props.onAbandon?.(referenceId);
                props.onDone();
              }}
            >
              Cancel resume
            </Button>
          )}
          {pending ? (
            <Button onClick={showFiles}>
              {referenceId === undefined ? 'Check pending files' : 'Leave file pending'}
            </Button>
          ) : null}
        </div>
      </div>
    </Card>
  );
}
