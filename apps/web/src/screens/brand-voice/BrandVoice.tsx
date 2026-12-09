// SPDX-License-Identifier: AGPL-3.0-only
//
// A client's brand voice questionnaire: not drawn yet, so its proofs fail on what they find.

import type { ReactElement } from 'react';
import type { OperationsClient } from '../../operations/client.ts';

export function BrandVoiceScreen(_props: {
  readonly client: OperationsClient;
  readonly grantKey: string;
  readonly clientId: string;
  readonly storage: Storage | null;
}): ReactElement {
  return <section className="page" data-screen="brand-voice" />;
}
