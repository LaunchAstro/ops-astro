// SPDX-License-Identifier: AGPL-3.0-only
import { useMemo, useState, type ReactElement } from 'react';
import { Banner, DoorCard } from '@launchastro/ui';
import { useHeldKeys } from '../../../data/held-keys.ts';
import { useRead } from '../../../data/use-read.ts';
import type { OperationsClient } from '../../../operations/client.ts';
import { pathTo } from '../../../routes.ts';
import { referenceDraftKey } from '../../../session/token.ts';
import { RecordState } from '../../../views/record-state.tsx';
import {
  referencesApi,
  type ReferenceListResult,
  type ReferencesApi,
  type ReferenceSummary,
} from './api.ts';
import { ReferencesList } from './References.tsx';
import { UploadPanel } from './UploadPanel.tsx';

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

function Files(
  props: ReferencesScreenProps & {
    readonly api: ReferencesApi;
    readonly value: ReferenceListResult;
    readonly editable: boolean;
    readonly reload: () => void;
  },
): ReactElement {
  const [resume, setResume] = useState<ReferenceSummary | null>(null);
  return (
    <div className="stack">
      {props.editable ? (
        <UploadPanel
          key={resume?.referenceId ?? 'new'}
          api={props.api}
          resume={resume}
          newOperationId={() => props.client.newOperationId()}
          onChanged={props.reload}
          onDone={() => setResume(null)}
        />
      ) : null}
      <ReferencesList
        references={props.value.references}
        api={props.api}
        editable={props.editable}
        storage={props.storage}
        storageKey={referenceDraftKey(props.client.businessKey)}
        ownerKey={`${props.grantKey}:${props.clientId}`}
        newOperationId={() => props.client.newOperationId()}
        onChanged={props.reload}
        onResume={setResume}
      />
    </div>
  );
}

export function ReferencesScreen(props: ReferencesScreenProps): ReactElement {
  const api = useMemo(
    () => referencesApi(props.client, props.clientId),
    [props.client, props.clientId],
  );
  const keys = useHeldKeys(props.client, true);
  const { state, reload } = useRead<ReferenceListResult>({
    grantKey: props.grantKey,
    run: api.list,
    deps: [props.client, props.clientId],
  });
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
      <RecordState state={state} subject="reference files" onRetry={reload} keep>
        {(value) => (
          <Files
            key={`${props.grantKey}:${props.clientId}:${String(editable)}`}
            {...props}
            api={api}
            value={value}
            editable={editable}
            reload={reload}
          />
        )}
      </RecordState>
    </section>
  );
}

/** The record keeps its own authorised read and offers no write controls. */
export function ReferencesSection(
  props: Omit<ReferencesScreenProps, 'storage'>,
): ReactElement | null {
  const api = useMemo(
    () => referencesApi(props.client, props.clientId),
    [props.client, props.clientId],
  );
  const { state, reload } = useRead<ReferenceListResult>({
    grantKey: props.grantKey,
    run: api.list,
    deps: [props.client, props.clientId],
  });
  if (state.outcome === 'denied' || (state.outcome === 'loading' && state.previous === null))
    return null;
  return (
    <section className="stack" aria-label="References" data-record-references>
      <h4 className="card__title">References</h4>
      <RecordState state={state} subject="reference files" onRetry={reload} keep>
        {(value) => (
          <ReferencesList
            references={value.references}
            api={api}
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
