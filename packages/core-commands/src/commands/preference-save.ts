// SPDX-License-Identifier: AGPL-3.0-only
//
// `preference.save` (MP-2-11a): a key of the caller's own preference row, and
// `preference.dismiss_tip` (MP-2-11): one guided tip merged into it. Both are
// self-scoped (`preference:write`): no grant is asked, and the body names no
// person, so the only row either can write is the caller's. Neither is
// audited (CS-2.8); the surface rows say so.

import { isTipRef, saveOrderOf, tipKey, TIPS_HELD_MAX } from '../../../core-wire/src/index.ts';
import {
  admitsPreference,
  dismissTip,
  isPreferenceKey,
  savePreference,
  type TenantQuery,
} from '../../../core-records/src/index.ts';
import { sentSaveOrder, type CommandContext } from './context.ts';
import { refuseCommand } from './refusal.ts';
import { applied, refused, type HandlerOutcome } from './outcome.ts';

const KEY_FIXES: readonly string[] = [
  'Name a preference this store keeps: appearance, rail.width, rail.collapsed, dock.width, dock.sheetHeight, task.chatWidth, columns.widths, todos.sort, tips.enabled, tips.dismissed, subtasks.showFinished, history.showTrail, tasks.pinned or agent.jobList.',
];

const VALUE_FIXES: readonly string[] = [
  'appearance takes light, dark or system.',
  'A width or height is a whole number of pixels above zero; columns.widths maps at most 64 column ids, of at most 64 characters, to one each.',
  'rail.collapsed takes true or false.',
  'todos.sort takes { key, direction }: key is task, due or priority, and direction is asc or desc.',
  'tips.enabled, subtasks.showFinished, history.showTrail and agent.jobList take true or false; tips.dismissed takes only {}, which brings every tip back.',
  'tasks.pinned takes an array of at most 128 unique lower-case UUID strings; [] clears the pins. Pinning grants no task access.',
];

const TIP_FIXES: readonly string[] = [
  "Send the tip's page (a route id such as agency:projects-board), its id (lower-case words and -) and its text version (a whole number from 1).",
];

const HELD_FIXES: readonly string[] = [
  `Bring back your dismissed tips in Settings first: the store keeps ${String(TIPS_HELD_MAX)}.`,
];

/** The refusal a save meets whose order was sent and is not one: it is never saved as unordered. */
export const ORDER_FIXES: readonly string[] = [
  "Send the save's order as its page's lower-case UUID, a dot and its number on that page, a whole number from 1; or send none.",
];

export async function saveOwnPreference(
  tx: TenantQuery,
  context: CommandContext,
  preference: string,
  value: unknown,
): Promise<HandlerOutcome> {
  if (!isPreferenceKey(preference)) {
    return refused(refuseCommand('FIELD_VALUE_INVALID', ['preference'], KEY_FIXES));
  }
  if (!admitsPreference(preference, value)) {
    return refused(refuseCommand('FIELD_VALUE_INVALID', ['value'], VALUE_FIXES));
  }
  const order = sentSaveOrder();
  const mark = saveOrderOf(order);
  if (order !== undefined && mark === undefined) {
    return refused(refuseCommand('FIELD_VALUE_INVALID', ['order'], ORDER_FIXES));
  }
  // A save its own page has already followed is answered applied and left out (#716).
  await savePreference(tx, context.session.personId, preference, value, mark);
  return applied(null, null, { preference });
}

export async function dismissOwnTip(
  tx: TenantQuery,
  context: CommandContext,
  request: { readonly page: unknown; readonly tip: unknown; readonly version: unknown },
): Promise<HandlerOutcome> {
  if (!isTipRef(request)) {
    return refused(refuseCommand('FIELD_VALUE_INVALID', ['page', 'tip', 'version'], TIP_FIXES));
  }
  const entry = tipKey(request.page, request.tip);
  const held = await dismissTip(
    tx,
    context.session.personId,
    entry,
    request.version,
    TIPS_HELD_MAX,
  );
  if (!held) return refused(refuseCommand('FIELD_VALUE_INVALID', ['tip'], HELD_FIXES));
  return applied(null, null, { tip: entry });
}
