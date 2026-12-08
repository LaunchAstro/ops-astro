// SPDX-License-Identifier: AGPL-3.0-only
//
// A CLIENT RECORD'S SERVICES (#2703; CS-7.7, R-CRM-4): an empty shell, so the
// card's tests compile before it is built.

import type { ReactElement } from 'react';
import type { RecordServiceView } from '../../../../../packages/core-wire/src/index.ts';
import type { CallResult } from '../../operations/client.ts';
import type { ContactSend } from '../contacts/contact-write.ts';

/** The business's services as `service.list` answered, or null while it is read. */
export type ServiceCatalogue = CallResult<{ readonly services: readonly RecordServiceView[] }>;

export function ClientServices(_props: {
  readonly clientId: string;
  readonly services: readonly RecordServiceView[];
  readonly catalogue: ServiceCatalogue | null;
  readonly archived: boolean;
  readonly send: ContactSend;
  readonly newOperationId: () => string;
  readonly onChanged: () => void;
}): ReactElement {
  return <section data-client-services />;
}
