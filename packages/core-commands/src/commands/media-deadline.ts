// SPDX-License-Identifier: AGPL-3.0-only
import { MediaStoreExpired } from '../../../core-records/src/review/media-budget.ts';
import type { Handler } from './handler-types.ts';
import type { MediaCommandName } from '../../../core-wire/src/surface-media-names.ts';
import { refused } from './outcome.ts';
import { REFUSALS } from './media-refusals.ts';

export function mediaDeadline<K extends MediaCommandName>(handler: Handler<K>): Handler<K> {
  return async (tx, context, request) => {
    try {
      return await handler(tx, context, request);
    } catch (error) {
      if (error instanceof MediaStoreExpired) return refused(REFUSALS.STORE_REFUSED);
      throw error;
    }
  };
}
