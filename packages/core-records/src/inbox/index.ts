// SPDX-License-Identifier: AGPL-3.0-only
//
// The inbox's way into the records package: reading, raising and clearing
// inbox items, the access check, mentions and the unattended list. The
// package's index re-exports this list whole.

export { readInboxItems, countOwedItems, INBOX_HISTORY_PAGE, INBOX_HISTORY_SCAN } from './read.ts';
export {
  INBOX_REASONS,
  MAILED_REASONS,
  owes,
  toldAtOnce,
  raiseInboxItem,
  stampSeen,
  recordDeliveryAttempt,
  type DeliveryState,
  type InboxAccess,
  type InboxFactKind,
  type InboxItem,
  type InboxAlert,
  type InboxReason,
  type InboxWorkState,
} from './items.ts';
export {
  inConversation,
  INTERNAL_ROLE_KEYS,
  REACH,
  readableNow,
  readScopes,
  taskAccess,
} from './access.ts';
export {
  raiseAssignment,
  raiseDecision,
  raiseEscalation,
  raiseIncident,
  raiseRunSettled,
} from './raise.ts';
export { raiseReplies } from './replies.ts';
export { raiseMentions, readMentions, seenBy, type Mentioned } from './mentions.ts';
export { toldByMention, withdrawUnnamed } from './edited-mentions.ts';
export { clearDecision, withdrawEndedGates } from './clear.ts';
export {
  closeListedNews,
  closeOpenedAssignment,
  closeTaskMentions,
  readsTaskNow,
  withdrawMentions,
} from './news.ts';
export {
  clearDeleteRequest,
  LIVE_DELETE_REQUEST,
  raiseDeleteRequest,
  withdrawLapsedDeleteRequests,
} from './delete-request.ts';
export { moveTaskMark, readUnreadTasks, type UnreadTask } from './task-unread.ts';
export { readUnattended, type UnattendedItem } from './unattended.ts';
