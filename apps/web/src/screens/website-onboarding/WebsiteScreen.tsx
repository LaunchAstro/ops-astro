// SPDX-License-Identifier: AGPL-3.0-only
//
// The website form's authorised read. The server owns reach and writes; session capabilities
// hold every input until the caller's write key is known. A different reader/client remounts it.

import type { ReactElement } from 'react';
import type { WebsiteQuestionnaireGetResult } from '../../../../../packages/core-wire/src/index.ts';
import { useHeldKeys } from '../../data/held-keys.ts';
import { useRead } from '../../data/use-read.ts';
import type { OperationsClient } from '../../operations/client.ts';
import { RecordState } from '../../views/record-state.tsx';
import { WebsiteForm } from './WebsiteForm.tsx';

export interface WebsiteScreenProps {
  readonly client: OperationsClient;
  readonly grantKey: string;
  readonly clientId: string;
  readonly storage: Storage | null;
}
function WebsiteReadScreen(props: WebsiteScreenProps): ReactElement {
  const keys = useHeldKeys(props.client, true);
  const { state, reload } = useRead<WebsiteQuestionnaireGetResult>({
    grantKey: props.grantKey,
    run: () =>
      props.client.read<WebsiteQuestionnaireGetResult>('questionnaire.get', {
        clientId: props.clientId,
        form: 'website_onboarding',
      }),
    deps: [props.client, props.clientId],
  });
  return (
    <RecordState state={state} subject="website questionnaire" onRetry={reload} keep>
      {(value) => (
        <WebsiteForm
          {...props}
          questionnaire={value.questionnaire}
          writes={keys === null ? null : keys.has('questionnaire:write')}
          reload={reload}
        />
      )}
    </RecordState>
  );
}
export function WebsiteScreen(props: WebsiteScreenProps): ReactElement {
  return <WebsiteReadScreen key={`${props.grantKey}:${props.clientId}`} {...props} />;
}
