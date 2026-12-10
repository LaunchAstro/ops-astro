// SPDX-License-Identifier: AGPL-3.0-only
import { DATABASE_STORAGE, type ObjectTransfers } from '../../core-records/src/review/storage.ts';
import type { ObjectCall } from './custody-object.ts';

export function custodyObjectStore(
  _custody: { readonly object: ObjectCall },
  _ref: string,
  _businessId: string,
): ObjectTransfers {
  return { ...DATABASE_STORAGE, partBytes: 64 * 1024 * 1024 };
}
