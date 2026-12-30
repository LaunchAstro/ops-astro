// SPDX-License-Identifier: AGPL-3.0-only
import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { Banner, DoorCard } from '@launchastro/ui';
import { useHeldKeys } from '../../../data/held-keys.ts';
import { useKeptOutage } from '../../../data/kept-outage.ts';
import { useLiveRefresh } from '../../../data/live-refresh.ts';
import { useRead, type UseReadResult } from '../../../data/use-read.ts';
import type { OperationsClient } from '../../../operations/client.ts';
import { pathTo } from '../../../routes.ts';
import { referenceDraftKey } from '../../../session/token.ts';
import { RecordState } from '../../../views/record-state.tsx';
import { drawsNothing, refusedReader } from '../../clients/questionnaire-parts.tsx';
import { referencesApi, type ReferenceListResult, type ReferencesApi } from './api.ts';
import { countWrites, useAskAgain, type Writes } from './checking.tsx';
import { useActiveOwner, useDownloadPresses } from './download-presses.tsx';
import { ReferencesList } from './References.tsx';
import { UploadPanel } from './UploadPanel.tsx';
import { nextUploadAttempt, type UploadAttempt, type UploadStatus } from './upload.ts';

export interface ReferencesScreenProps {
  readonly client: OperationsClient;
  readonly grantKey: string;
  readonly clientId: string;
  readonly storage: Storage | null;
}

export function ReferencesDoor(props: { readonly clientId: string }): ReactElement {
  return (
    <DoorCard
      look="row"
      href={pathTo('portal:brand-voice-references', { client: props.clientId })}
      title="References"
      sub="Share files and tell us what to keep, change or move away from."
    />
  );
}

type FilesProps = ReferencesScreenProps &
  UseReadResult<ReferenceListResult> & {
    readonly api: ReferencesApi;
    readonly editable: boolean;
  };

function usePendingUploads({ state, client, reload }: FilesProps) {
  const newOperationId = () => client.newOperationId();
  const attempts = useRef(new Map<string, UploadAttempt>());
  const unlisted = useRef<UploadAttempt | null>(null);
  const keepAttempt = (attempt: UploadAttempt) => {
    unlisted.current = attempt;
    if (attempt.handle) attempts.current.set(attempt.handle.referenceId, attempt);
  };
  const onChanged = () => {
    // A read already in flight when the upload stopped can predate its creation.
    unlisted.current = null;
    reload();
  };
  const attemptFor = (id: string, initial?: UploadAttempt) => {
    const attempt = nextUploadAttempt(newOperationId, attempts.current.get(id) ?? initial);
    if (initial?.handle) attempt.handle ??= initial.handle;
    attempts.current.set(id, attempt);
    return attempt;
  };
  const [uploadStatus, setStatus] = useState<ReadonlyMap<string, UploadStatus>>(() => new Map());
  const onStatus = (id: string, status: UploadStatus | null) =>
    setStatus((current) => {
      const previous = current.get(id);
      if (previous && previous !== 'busy' && previous !== 'denied') return current;
      const next = new Map(current);
      if (status === null) next.delete(id);
      else next.set(id, status);
      return next;
    });
  useEffect(() => {
    if (state.outcome === 'loading' || state.outcome === 'unavailable') return;
    if (state.outcome === 'denied') unlisted.current = null;
    const pending = new Set(
      state.value?.references
        .filter((row) => row.status === 'pending')
        .map((row) => row.referenceId),
    );
    for (const [id, attempt] of attempts.current)
      if (!pending.has(id) && attempt !== unlisted.current) attempts.current.delete(id);
    setStatus((current) =>
      current.size > 0 ? new Map([...current].filter(([id]) => pending.has(id))) : current,
    );
  }, [state]);
  const onAbandon = (id?: string | null) => {
    const refreshing = state.outcome === 'loading' && state.previous !== null;
    if (state.outcome !== 'ready' && !refreshing) return;
    if (unlisted.current || (id && attempts.current.get(id)?.completion === 'sent')) onChanged();
  };
  return { onAbandon, attemptFor, keepAttempt, uploadStatus, onStatus, onChanged, newOperationId };
}

/** The one upload panel: a pending file's to resume, or a new file's, with its control focused if asked. */
function usePanel(onAbandon: (id?: string | null) => void) {
  const [panelId, setPanelId] = useState<string | null>(null);
  const [focusAsked, setFocusAsked] = useState(false);
  const onFocused = useCallback(() => setFocusAsked(false), []);
  const openPanel = (id: string | null): void => {
    onAbandon(panelId);
    setPanelId(id);
    setFocusAsked(id === null);
  };
  return { panelId, openPanel, onDone: () => setPanelId(null), focus: { focusAsked, onFocused } };
}

// oxlint-disable-next-line max-lines-per-function -- the upload panel and the list share one page's state
function Files(props: FilesProps): ReactElement {
  const active = useActiveOwner();
  const { onAbandon, keepAttempt, ...pending } = usePendingUploads(props);
  const { panelId, openPanel, onDone, focus } = usePanel(onAbandon);
  const [otherFiles, setOtherFiles] = useState<ReadonlySet<string> | null>(null);
  const { presses, missed } = useDownloadPresses(props.state);
  const uploads = { api: props.api, refreshing: props.state.outcome === 'loading', ...pending };
  const { state } = props;
  const list = state.outcome === 'loading' ? state.previous : state.value;
  const references = list?.references;
  const resume = references?.find((row) => row.referenceId === panelId && row.status === 'pending');
  return (
    <div className="stack">
      {props.editable && state.outcome !== 'denied' ? (
        <UploadPanel
          key={panelId ?? 'new'}
          {...uploads}
          references={references ?? null}
          resume={resume ?? null}
          uploads={list?.uploads ?? 'open'}
          {...focus}
          onUploading={setOtherFiles}
          keepAttempt={keepAttempt}
          onAbandon={onAbandon}
          onDone={onDone}
        />
      ) : null}
      {missed}
      <RecordState state={state} subject="reference files" onRetry={pending.onChanged} keep>
        {(value) => (
          <ReferencesList
            {...uploads}
            presses={presses}
            onChanged={() => active.current && pending.onChanged()}
            onStatus={(id, status) => active.current && pending.onStatus(id, status)}
            references={value.references}
            availableDuringUpload={otherFiles}
            editable={props.editable}
            storage={props.storage}
            storageKey={referenceDraftKey(props.client.businessKey)}
            ownerKey={`${props.grantKey}:${props.clientId}`}
            onResume={(row) => openPanel(row.referenceId)}
            onChooseAnother={() => openPanel(null)}
            uploads={value.uploads}
            resumeId={resume?.referenceId ?? null}
          />
        )}
      </RecordState>
    </div>
  );
}

export function ReferencesScreen(props: ReferencesScreenProps): ReactElement {
  const [writes] = useState<Writes>(() => ({ open: 0, ended: 0 }));
  const api = useMemo(
    () => countWrites(referencesApi(props.client, props.clientId), writes),
    [props.client, props.clientId, writes],
  );
  const keys = useHeldKeys(props.client, true);
  const read = useRead<ReferenceListResult>({
    grantKey: props.grantKey,
    run: api.list,
    deps: [props.client, props.clientId],
  });
  const { state, reload } = read;
  // A plain refresh would switch controls off, and take the cards away when it fails (#4200).
  const look = useAskAgain(read, api.list, writes);
  useLiveRefresh(
    props.client,
    props.grantKey,
    `questionnaire:${props.clientId}`,
    look,
    !refusedReader(state),
  );
  const editable = keys?.has('questionnaire:write') === true;
  return (
    <section className="page stack reference-files" data-screen="brand-voice-references">
      <h1 className="t-title">References</h1>
      <a href={pathTo('portal:brand-voice', { client: props.clientId })}>Back to brand voice</a>
      {keys !== null && !editable ? (
        <Banner tone="info" lead="Preview.">
          The client uploads files and adds notes. You can read and download their ready files.
        </Banner>
      ) : null}
      <Files
        key={`${props.grantKey}:${props.clientId}:${String(editable)}`}
        {...props}
        api={api}
        state={state}
        editable={editable}
        reload={reload}
      />
    </section>
  );
}

/**
 * The record keeps its own authorised read and offers no write controls. It reads again when the
 * client's files or the questionnaire beside them change (#4198), and on the fallback.
 * Once refused it is not asked again, and an outage stays drawn while it is tried again (#3931).
 */
export function ReferencesSection(
  props: Omit<ReferencesScreenProps, 'storage'>,
): ReactElement | null {
  const api = useMemo(
    () => referencesApi(props.client, props.clientId),
    [props.client, props.clientId],
  );
  const { state, reload, refresh } = useRead<ReferenceListResult>({
    grantKey: props.grantKey,
    run: api.list,
    deps: [props.client, props.clientId],
  });
  const asks = !refusedReader(state);
  useLiveRefresh(props.client, props.grantKey, `questionnaire:${props.clientId}`, refresh, asks);
  const drawn = useKeptOutage(state);
  const { presses, missed } = useDownloadPresses(state);
  if (drawsNothing(drawn)) return null;
  return (
    <section className="stack" aria-label="References" data-record-references>
      <h4 className="card__title">References</h4>
      {missed}
      <RecordState state={drawn} subject="reference files" onRetry={reload} keep>
        {(value) => (
          <ReferencesList
            references={value.references}
            api={api}
            presses={presses}
            editable={false}
            storage={null}
            storageKey=""
            ownerKey={`${props.grantKey}:${props.clientId}`}
            newOperationId={() => props.client.newOperationId()}
            onChanged={reload}
          />
        )}
      </RecordState>
    </section>
  );
}
