// SPDX-License-Identifier: AGPL-3.0-only
//
// The section reads' operands and answers (Review, Docs, My time, a client's record, team chat),
// joined into `ReadOperands` and `ReadResult` in `requests.ts` through one name each, which keeps
// that file under its line cap.

import type { ReferenceListResult, ReferenceSignedResult } from './references-read.ts';

import type { HandoffReadOperands } from './questionnaire-handoff.ts';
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
import type {
  ChatChannelsResult,
  ChatConversationsResult,
  ChatMessagesResult,
  CredentialListResult,
  QuestionnaireHandoffResult,
  WebsiteQuestionnaireGetResult,
} from '../../../core-wire/src/index.ts';

type NoOperands = Readonly<Record<never, never>>;

/** Settings ▸ Access's agent credentials (#1837): no operand. */
interface CredentialReadOperands {
  readonly 'credential.list': Readonly<Record<never, never>>;
}

export interface SectionReadOperands
  extends
    ReviewReadOperands,
    DocsReadOperands,
    TimeReadOperands,
    ClientReadOperands,
    HandoffReadOperands,
    CredentialReadOperands {
  /** The reader's team conversations, each with its unread (C71-D). */
  readonly 'chat.conversations': NoOperands;
  readonly 'chat.channels': NoOperands;
  /** One conversation's messages, the reader's own member row the filter. */
  readonly 'chat.messages': { readonly conversationId: string };
}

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
  | ClientTagListResult
  | ChatChannelsResult
  | ChatConversationsResult
  | ChatMessagesResult
  | CredentialListResult;
