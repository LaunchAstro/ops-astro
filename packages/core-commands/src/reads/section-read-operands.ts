// SPDX-License-Identifier: AGPL-3.0-only
//
// The section reads' operands and answers (Review, Docs, My time, a client's record), joined into `ReadOperands` and
// `ReadResult` in `requests.ts` through one name each, which keeps that file under its line cap.

import type { DocsReadOperands, DocsReadsResult } from './docs-read-operands.ts';
import type { ReviewReadOperands, ReviewReadsResult } from './review-read-operands.ts';
import type { TimeReadOperands, TimeReadsResult } from './time-read-operands.ts';
import type {
  ClientLoginGetResult,
  ClientReadOperands,
  QuestionnaireGetResult,
  RecordGetResult,
  ServiceListResult,
} from './client-reads.ts';

export interface SectionReadOperands
  extends ReviewReadOperands, DocsReadOperands, TimeReadOperands, ClientReadOperands {}

export type SectionReadsResult =
  | ReviewReadsResult
  | DocsReadsResult
  | TimeReadsResult
  | RecordGetResult
  | QuestionnaireGetResult
  | ClientLoginGetResult
  | ServiceListResult;
