// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useRef, useState, type ReactElement } from 'react';
import { Banner, Button, Card, Meter } from '@launchastro/ui';
import { tabOwnerGeneration } from '../../../session/token.ts';
import type { ReferencesApi, ReferenceSummary } from './api.ts';
import { REFERENCE_TYPES, uploadReference, uploadRefusal, type UploadAttempt } from './upload.ts';
/* oxlint-disable max-lines-per-function -- the upload form and the lifetime of its one attempt stay together */

export function UploadPanel(props: {
  readonly api: ReferencesApi;
  readonly resume: ReferenceSummary | null;
  readonly newOperationId: () => string;
  readonly onChanged: () => void;
  readonly onDone: () => void;
}): ReactElement {
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(0);
  const [failure, setFailure] = useState<string | null>(null);
  const attempt = useRef<UploadAttempt | null>(null);
  const controller = useRef<AbortController | null>(null);
  const input = useRef<HTMLInputElement | null>(null);
  const generation = useRef(tabOwnerGeneration());
  const alive = useRef(true);
  const owned = () => alive.current && generation.current === tabOwnerGeneration();
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      controller.current?.abort();
    };
  }, []);
  const run = async (): Promise<void> => {
    if (file === null || busy || controller.current !== null || !owned()) return;
    const refused = uploadRefusal(file);
    if (refused !== null) {
      setFailure(refused);
      return;
    }
    if (
      props.resume !== null &&
      (file.name !== props.resume.originalName ||
        file.size !== props.resume.byteCount ||
        file.type !== props.resume.type)
    ) {
      setFailure('Choose the same file to resume this upload.');
      return;
    }
    setBusy(true);
    setFailure(null);
    controller.current = new AbortController();
    attempt.current ??= { startId: props.newOperationId(), completeId: props.newOperationId() };
    try {
      if (props.resume !== null && attempt.current.handle === undefined) {
        const parts = await props.api.parts(props.resume.referenceId);
        if (!('ok' in parts))
          throw new Error('The pending upload could not be resumed. Try again.');
        attempt.current.handle = {
          referenceId: props.resume.referenceId,
          partBytes: parts.value.partBytes,
        };
      }
      await uploadReference({
        file,
        api: props.api,
        attempt: attempt.current,
        fetch: globalThis.fetch,
        signal: controller.current.signal,
        isCurrent: owned,
        onProgress: (bytes) => {
          if (owned()) setSent(bytes);
        },
      });
      if (!owned()) return;
      setFile(null);
      if (input.current !== null) input.current.value = '';
      attempt.current = null;
      setSent(0);
      props.onDone();
    } catch {
      if (owned())
        setFailure('The upload was interrupted. Retry to resume, or remove the pending file.');
    } finally {
      controller.current = null;
      if (owned()) {
        setBusy(false);
        props.onChanged();
      }
    }
  };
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
            disabled={busy}
            onChange={(event) => {
              const selected = event.target.files?.[0] ?? null;
              setFile(selected);
              setSent(0);
              attempt.current = null;
              setFailure(selected === null ? null : uploadRefusal(selected));
            }}
          />
        </label>
        {file === null ? null : (
          <>
            <p>{file.name}</p>
            <Meter label="Upload progress" value={sent} max={file.size || 1} />
          </>
        )}
        {failure === null ? null : (
          <Banner tone="bad" lead="Not uploaded.">
            {failure}
          </Banner>
        )}
        <div className="form__actions">
          <Button
            variant="primary"
            disabled={file === null || uploadRefusal(file) !== null}
            busy={busy ? 'Uploading' : undefined}
            onClick={() => void run()}
          >
            {failure === null ? 'Upload' : 'Retry upload'}
          </Button>
          {props.resume === null ? null : (
            <Button disabled={busy} onClick={props.onDone}>
              Cancel resume
            </Button>
          )}
        </div>
      </div>
    </Card>
  );
}
