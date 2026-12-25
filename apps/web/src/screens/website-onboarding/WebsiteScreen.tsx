// SPDX-License-Identifier: AGPL-3.0-only
//
// The website form's authorised read. The server owns reach and writes; session capabilities
// hold every input until the caller's write key is known. A different reader/client remounts it.
//
// The read follows its client's `questionnaire` topic (#3356), as the brand voice form does, and
// the fallback without one. A read again that fails takes the form off the page; what it holds
// (`use-website-hold.ts`) stays here, so the next good one draws the same section and its waiting
// answers, and Submit goes again under its first id.

import type { ReactElement } from 'react';
import type { WebsiteQuestionnaireGetResult } from '../../../../../packages/core-wire/src/index.ts';
import { useHeldKeys } from '../../data/held-keys.ts';
import { useLiveRefresh } from '../../data/live-refresh.ts';
import { useRead } from '../../data/use-read.ts';
import type { OperationsClient } from '../../operations/client.ts';
import { RecordState } from '../../views/record-state.tsx';
import { moment } from '../brand-voice/use-voice-saves.ts';
import { useWebsiteHold } from './use-website-hold.ts';
import { WebsiteForm } from './WebsiteForm.tsx';

export interface WebsiteScreenProps {
  readonly client: OperationsClient;
  readonly grantKey: string;
  readonly clientId: string;
  readonly storage: Storage | null;
}
function WebsiteReadScreen(props: WebsiteScreenProps): ReactElement {
  const keys = useHeldKeys(props.client, true);
  const { state, reload, refresh } = useRead<
    WebsiteQuestionnaireGetResult & { readonly asked: number }
  >({
    grantKey: props.grantKey,
    run: async () => {
      const asked = moment();
      const read = await props.client.read<WebsiteQuestionnaireGetResult>('questionnaire.get', {
        clientId: props.clientId,
        form: 'website_onboarding',
      });
      return 'ok' in read ? { ...read, value: { ...read.value, asked } } : read;
    },
    deps: [props.client, props.clientId],
  });
  useLiveRefresh(props.client, props.grantKey, `questionnaire:${props.clientId}`, refresh);
  const read = state.outcome === 'loading' ? state.previous : state.value;
  const writes = keys === null ? null : keys.has('questionnaire:write');
  const hold = useWebsiteHold({ ...props, read, writes, reload });
  return (
    <RecordState state={state} subject="website questionnaire" onRetry={reload} keep>
      {(value) => (
        <WebsiteForm {...props} questionnaire={value.questionnaire} writes={writes} hold={hold} />
      )}
    </RecordState>
  );
}
export function WebsiteScreen(props: WebsiteScreenProps): ReactElement {
  return <WebsiteReadScreen key={`${props.grantKey}:${props.clientId}`} {...props} />;
}
