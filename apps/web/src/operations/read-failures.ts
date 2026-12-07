// SPDX-License-Identifier: AGPL-3.0-only
//
// Every read that failed, counted as its answer arrives (#2636): a refusal or
// an outage answering a read of one record in one business, whichever reader
// in the tab asked, and whatever becomes of the answer after it: drawn or
// not, taken in or turned away by its reader, superseded by a newer read,
// joined to a newer read's answer, or batched with a later one before React
// draws. Something that must not outlive a failed read of its record (the
// Agent pane's words on a money write) notes the count, compares it with the
// count now, and hears when it rises.

import type { ReadName } from './read-names.ts';
import type { CallResult } from './results.ts';
import { isUuid } from '../session/storage-slot.ts';

const counts = new Map<string, number>();
const listeners = new Set<() => void>();
/** A record as the server tells records apart: an id in any case is the same id; a key exactly. */
const at = (businessKey: string, name: ReadName, recordId: string): string =>
  `${businessKey}\u0000${name}\u0000${isUuid(recordId) ? recordId.toLowerCase() : recordId}`;

/** Count `result` against the record `body` names when it is a refusal or an outage; return it. */
export function noteRead<T>(
  businessKey: string,
  name: ReadName,
  body: Readonly<Record<string, unknown>>,
  result: CallResult<T>,
): CallResult<T> {
  const record = body['recordId'];
  if ('ok' in result || typeof record !== 'string') return result;
  const key = at(businessKey, name, record);
  counts.set(key, (counts.get(key) ?? 0) + 1);
  for (const listener of listeners) listener();
  return result;
}

/** How many reads named `name` of any of `records` in this business have failed so far. */
export function failedReads(
  businessKey: string,
  name: ReadName,
  records: Iterable<string>,
): number {
  let total = 0;
  for (const record of new Set(records)) total += counts.get(at(businessKey, name, record)) ?? 0;
  return total;
}

/** Hear every failed read as it is counted; the answer stops it. */
export function onFailedRead(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
