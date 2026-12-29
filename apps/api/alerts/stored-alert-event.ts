// SPDX-License-Identifier: AGPL-3.0-only
//
// `alertEvent` (sink.ts) for an alert the forwarder kept in the outbox (0048). Its kind is text
// there, and a newer version may have written one this build does not know.

import { storedAlert, type Where } from './catalogue.ts';
import { base, type SinkEvent } from './sink.ts';

export function storedAlertEvent(
  kind: string,
  where: Where,
  release: string | undefined,
  id: string,
): SinkEvent {
  const message = { formatted: storedAlert(kind, where).text };
  return { ...base('warning', kind, where, release, id), message };
}
