// SPDX-License-Identifier: AGPL-3.0-only
//
// The form commands' requests (#4204), members of `CommandRequest` (`requests.ts`). Every value
// is checked in its handler (`enquiry-forms.ts`).

import type { Envelope } from './request-envelope.ts';

export type FormRequest =
  | ({ readonly command: 'form.create'; readonly name?: unknown } & Envelope)
  | ({
      readonly command: 'form.save_draft';
      readonly formId: string;
      readonly expectedRevision?: unknown;
      readonly name?: unknown;
      readonly draft?: unknown;
    } & Envelope)
  | ({
      readonly command: 'form.publish';
      readonly formId: string;
      readonly expectedRevision?: unknown;
    } & Envelope)
  | ({ readonly command: 'form.close'; readonly formId: string } & Envelope)
  | ({ readonly command: 'form.reopen'; readonly formId: string } & Envelope);
