// SPDX-License-Identifier: AGPL-3.0-only
//
// The section reads' operands and answers (Review, Docs, My time, a client's record), joined into `ReadOperands` and
// `ReadResult` in `requests.ts` through one name each, which keeps that file under its line cap.

import type { ReferenceListResult, ReferenceSignedResult } from './references-read.ts';

import type { HandoffReadOperands } from './questionnaire-handoff.ts';
import type { QuestionnaireHandoffResult } from '../../../core-wire/src/index.ts';
import type { DocsReadOperands, DocsReadsResult } from './docs-read-operands.ts';
import type { ReviewReadOperands, ReviewReadsResult } from './review-read-operands.ts';
import type { TimeReadOperands, TimeReadsResult } from './time-read-operands.ts';
import type {
  ClientLoginGetResult,
  ClientTagListResult,
  ClientAiPermissionResult,
  ClientReadOperands,
  QuestionnaireGetResult,
  RecordGetResult,
  ServiceListResult,
} from './client-reads.ts';
import type { WebsiteQuestionnaireGetResult } from '../../../core-wire/src/index.ts';

export interface SectionReadOperands
  extends
    ReviewReadOperands,
    DocsReadOperands,
    TimeReadOperands,
    ClientReadOperands,
    HandoffReadOperands {}

export type SectionReadsResult =
  | ReferenceListResult
  | ReferenceSignedResult
  | QuestionnaireHandoffResult
  | ReviewReadsResult
  | DocsReadsResult
  | TimeReadsResult
  | RecordGetResult
  | QuestionnaireGetResult
  | ClientLoginGetResult
  | WebsiteQuestionnaireGetResult
  | ClientAiPermissionResult
  | ServiceListResult
  | ClientTagListResult;
