// SPDX-License-Identifier: AGPL-3.0-only
//
// A forwarder put back to an older version may find an alert waiting whose kind only the newer one
// knows. It is sent in general words, and the alerts behind it are sent too: all of them leave in
// one transaction, so one that could not be worded used to hold every later one back. No database:
// the outbox is a stand-in that answers the forwarder's own statements.

import { expect, it } from 'vitest';
import { plainAlert, storedAlert } from '../../apps/api/alerts/catalogue.ts';
import type { SinkEvent } from '../../apps/api/alerts/sink.ts';
import { createForwarder } from '../../apps/forwarder/forward.ts';
import type { AdminConnection } from '../../packages/core-records/src/tenancy/database.ts';

const NEWER = 'a-kind-from-a-newer-version';

/** An outbox with these alerts waiting and no signal, which keeps what is deleted from it. */
function outbox(kinds: readonly string[]) {
  const waiting = kinds.map((kind, at) => ({ kind, id: String(at).padStart(32, '0') }));
  const cleared: string[] = [];
  const answer = (text: string, parameters: readonly unknown[]): readonly unknown[] => {
    if (text.startsWith('select id, kind from ops.api_alerts')) return waiting;
    if (text.startsWith('delete from ops.api_alerts')) cleared.push(...(parameters[0] as string[]));
    if (text.includes('count(*)::int as dropped'))
      return [{ dropped: 0, last: null, now: new Date() }];
    return [];
  };
  const execute = (text: string, parameters: readonly unknown[] = []) =>
    Promise.resolve(answer(text, parameters));
  const database = {
    execute,
    transaction: (run: (each: typeof execute) => Promise<unknown>) => run(execute),
  } as unknown as AdminConnection;
  return { database, waiting, cleared };
}

it('sends an alert it has no words for, and the one waiting behind it', async () => {
  const { database, waiting, cleared } = outbox([NEWER, 'secret-scan-failed']);
  const sent: SinkEvent[] = [];
  await createForwarder({
    database,
    send: (event) => {
      sent.push(event);
      return Promise.resolve();
    },
    where: 'production',
    root: process.cwd(),
  }).once();
  expect(sent.map((event) => event.tags['alert'])).toStrictEqual([NEWER, 'secret-scan-failed']);
  expect(cleared).toStrictEqual(waiting.map((alert) => alert.id));
});

it('says plainly that it has no words for it, and names no blank', () => {
  // `constructor` is a name every object answers to: it is no alert's words either.
  for (const kind of [NEWER, 'constructor']) {
    const { title, text } = storedAlert(kind, 'production');
    expect(title).toBe('An alert this version has no words for was raised on production');
    expect(text).toContain('What happens next: The owner looks up');
    expect(text).not.toMatch(/undefined|\{/u);
  }
  // One it knows keeps its own words.
  expect(storedAlert('secret-scan-failed', 'staging')).toStrictEqual(
    plainAlert('secret-scan-failed', 'staging'),
  );
});
