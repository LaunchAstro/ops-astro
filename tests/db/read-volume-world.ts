// SPDX-License-Identifier: AGPL-3.0-only
//
// What the read volume suites (#3999) share: the outbox as an instance of the
// API writes it, under a key of the file's own, the real forwarder on logins of
// its own, and a wait, which is every stored time moved back. A suite hands in
// the database it opened. Every name is made up.

import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import { afterAll, beforeAll, beforeEach } from 'vitest';
import type { SecuritySignal } from '../../apps/api/alerts/detect.ts';
import { createOutboxAlerts, type OutboxAlerts } from '../../apps/api/alerts/outbox.ts';
import type { SinkEvent } from '../../apps/api/alerts/sink.ts';
import { createForwarder } from '../../apps/forwarder/forward.ts';
import {
  connectAsAdmin,
  connectOutbox,
  type AdminConnection,
} from '../../packages/core-records/src/index.ts';
import { databaseUrlFromEnvironment, type FreshDatabase } from '../support/fresh-database.ts';
import { loginIn } from './backup-identity.fixture.ts';

export const ALERT = 'export-volume';
export const KEY: Uint8Array = randomBytes(32);
export const noDatabase: boolean = databaseUrlFromEnvironment() === undefined;
const ROOT = resolve(import.meta.dirname, '../..');

export type Read = Extract<SecuritySignal, { kind: 'export' }>;

/** `who` handed `records` by one read of the kind `what`. */
export const read = (
  who: string,
  records: readonly string[],
  what: Read['what'] = 'questionnaire-answers',
  business = 'alpha',
): Read => ({ kind: 'export', business, who, what, records, items: records.length });

export interface Volume {
  readonly admin: <T = Record<string, unknown>>(
    text: string,
    values?: readonly unknown[],
  ) => Promise<readonly T[]>;
  /** The outbox alerts of one API instance while `run` runs, all of them in when it is done. */
  readonly appending: (
    run: (alerts: OutboxAlerts) => Promise<void> | void,
    key?: Uint8Array,
  ) => Promise<void>;
  /** Signals into the outbox, one after another. */
  readonly signals: (...each: readonly SecuritySignal[]) => Promise<void>;
  readonly forwarder: (sent: SinkEvent[], which?: 0 | 1) => ReturnType<typeof createForwarder>;
  /** What one pass of a forwarder started for it sends. */
  readonly pass: () => Promise<readonly string[]>;
  /** The forwarder's own connection, and its login's address. */
  readonly own: () => { readonly database: AdminConnection; readonly url: string };
  /** Every row and every raise `minutes` older: what a wait of that long leaves. */
  readonly later: (minutes: number) => Promise<void>;
  readonly rows: (table: string) => Promise<number>;
}

export const kinds = (sent: readonly SinkEvent[]): readonly string[] =>
  sent.map((event) => event.tags['alert'] ?? '');

/** The helpers over `database`, with two forwarders' connections, emptied before each case. */
// eslint-disable-next-line max-lines-per-function -- one world, built in one place
export function useVolume(database: () => FreshDatabase): Volume {
  let login: { readonly url: string; readonly name: string };
  let forwarders: readonly AdminConnection[] = [];
  const admin: Volume['admin'] = async (text, values) =>
    await database().admin.execute(text, values as unknown[]);

  beforeAll(async () => {
    if (noDatabase) return;
    login = await loginIn(database(), 'ops_astro_forwarder', 'fw');
    forwarders = [0, 1].map(() => connectAsAdmin(login.url, { source: 'forwarder' }));
  }, 180_000);
  beforeEach(async () => {
    if (noDatabase) return;
    await admin('truncate ops.api_events, ops.api_alerts, ops.security_alert_log');
  });
  afterAll(async () => {
    if (noDatabase) return;
    await Promise.all(forwarders.map(async (one) => await one.close()));
    await admin(`drop owned by "${login.name}"`);
    await admin(`drop role "${login.name}"`);
  });

  const appending: Volume['appending'] = async (run, key = KEY) => {
    const outbox = connectOutbox(database().appUrl, { source: 'runtime' });
    const alerts = createOutboxAlerts({ outbox, key, where: 'staging', root: ROOT });
    await run(alerts);
    await alerts.settled();
    await outbox.close();
  };
  const own: Volume['own'] = () => {
    const [first] = forwarders;
    if (first === undefined) throw new Error('no forwarder login');
    return { database: first, url: login.url };
  };
  const forwarder: Volume['forwarder'] = (sent, which = 0) =>
    createForwarder({
      database: forwarders[which] ?? own().database,
      send: (event) => Promise.resolve(void sent.push(event)),
      where: 'staging',
      root: ROOT,
    });
  return {
    admin,
    appending,
    own,
    forwarder,
    signals: async (...each) =>
      await appending(async (alerts) => {
        for (const one of each) {
          alerts.observe(one);
          // oxlint-disable-next-line no-await-in-loop -- in the order given
          await alerts.settled();
        }
      }),
    pass: async () => {
      const sent: SinkEvent[] = [];
      await forwarder(sent).once();
      return kinds(sent);
    },
    later: async (minutes) => {
      await admin(`update ops.api_events set at = at - interval '${minutes} minutes'`);
      await admin(`update ops.security_alert_log set at = at - interval '${minutes} minutes'`);
    },
    rows: async (table) =>
      (await admin<{ n: number }>(`select count(*)::int as n from ${table}`))[0]?.n ?? -1,
  };
}
