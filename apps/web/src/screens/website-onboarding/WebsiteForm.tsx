// SPDX-License-Identifier: AGPL-3.0-only
//
// The website questionnaire's section navigation and answer form.

import type { ReactElement } from 'react';
import type { OperationsClient } from '../../operations/client.ts';
import type { WebsiteData } from './model.ts';

export interface WebsiteFormProps {
  readonly client: OperationsClient;
  readonly clientId: string;
  readonly storage: Storage | null;
  readonly questionnaire: WebsiteData;
  readonly writes: boolean | null;
  readonly reload: () => void;
}
export function WebsiteForm(_props: WebsiteFormProps): ReactElement {
  return <section />;
}
