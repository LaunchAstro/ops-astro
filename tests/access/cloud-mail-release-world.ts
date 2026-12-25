// SPDX-License-Identifier: AGPL-3.0-only
//
// The cloud mail world with its set-up done and mail off (cloud-mail-release-parts.ts), made
// anew before each case with nothing left waiting: the release as alpha's operator, one pass of
// the worker, what waits, and what the audit chain and the switch hold.

import { beforeAll, beforeEach } from 'vitest';
import { connectAsAdmin, type AdminConnection } from '../../packages/core-records/src/index.ts';
import { runCloudMail } from '../../packages/core-custody/src/mail-run.ts';
import type { MailTransport } from '../../packages/core-custody/src/mail-dispatch.ts';
import {
  holdWaiting,
  mailWaiting,
  RELEASE_CLASSES,
  type ReleaseClass,
} from '../../scripts/ops/cloud-mail-waiting.ts';
import type { ReleaseSeams } from '../../scripts/ops/cloud-mail-release.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { c } from './c39-t-world.ts';
import {
  cipher,
  cloud,
  identity,
  noDatabase,
  sender,
  useCloudMailWorld,
  w,
} from './cloud-mail-world.ts';
import {
  gateFor,
  plantMailParts,
  releaseAs,
  withMailLogin,
  type Released,
} from './cloud-mail-release-parts.ts';

/** The owner test each case starts with, delivered. */
export const planted = { test: '' };

export function useReleaseWorld(): void {
  useCloudMailWorld();
  beforeAll(() => {
    if (!noDatabase) planted.test = '';
  });
  beforeEach(async () => {
    if (noDatabase) return;
    await w.db.admin.transaction(async (query) => {
      for (const only of RELEASE_CLASSES) {
        // oxlint-disable-next-line no-await-in-loop -- one class at a time
        await holdWaiting(query, only, false);
      }
    });
    planted.test = await plantMailParts(w.db.admin, { business: w.alpha, worker: cloud.worker });
  });
}

/** The release as alpha's operator, on the world's connection or one of its own. */
export async function release(
  only: ReleaseClass,
  options: {
    readonly sendWaiting?: boolean;
    readonly admin?: AdminConnection;
    readonly seams?: Partial<ReleaseSeams>;
  } = {},
): Promise<Released> {
  return await releaseAs(
    withMailLogin(options.admin ?? w.db.admin, w.db.restrictedRole),
    gateFor(c.admin.personId, w.alpha),
    { only, sendWaiting: options.sendWaiting === true },
    options.seams,
  );
}

/** Another owner connection, for a release that must run beside the world's own. */
export function anotherAdmin(): AdminConnection {
  const url = new URL(databaseUrlFromEnvironment() ?? '');
  url.pathname = `/${w.db.name}`;
  return connectAsAdmin(url.toString());
}

/** One pass of the worker, as the sending function runs it. */
export async function pass(provider: MailTransport): Promise<void> {
  await runCloudMail({
    cipher,
    identity: { ...identity, from: `hello@${sender.subdomain}` },
    provider,
    ownerTestTo: 'owner@example.test',
    database: cloud.database,
    businesses: [w.alpha],
    pace: async () => {},
  });
}

/** The next minute's pass, due now. */
export async function tick(provider: MailTransport): Promise<void> {
  await w.db.admin.execute(
    "update ops.mail_control set next_pass_at = now() - interval '1 second' where singleton",
  );
  await pass(provider);
}

/** Who was written to, in order of address. */
export const to = (heard: readonly string[]): readonly string[] =>
  heard.flatMap((body) => (JSON.parse(body) as { to: string[] }).to).toSorted();

/** One class's mail, as `kind: waiting/stopped`. */
export const waits = async (only: ReleaseClass): Promise<Record<string, string>> =>
  Object.fromEntries(
    (await mailWaiting(w.db.admin.execute, only)).map((one) => [
      one.kind,
      `${String(one.waiting)}/${String(one.stopped)}`,
    ]),
  );

export const control = async (): Promise<unknown> =>
  (
    await w.db.admin.execute(
      'select mode, release_classes, owner_test_job, day_reserved from ops.mail_control',
    )
  )[0];

export const scheduleOn = async (): Promise<void> => {
  await w.db.admin.execute('update cron.job set active = true');
};

export const chainEnd = async (): Promise<string> =>
  (
    await w.db.admin.execute<{ seq: string }>(
      'select coalesce(max(seq), 0)::text as seq from audit_events where business_id = $1',
      [w.alpha],
    )
  )[0]?.seq ?? '0';

/** The mail acts in alpha's chain since `from`, and who did each. */
export async function audited(
  from: string,
): Promise<readonly { command: string; actor_id: string }[]> {
  return await w.db.admin.execute(
    `select command, actor_id from audit_events where business_id = $1 and command like 'mail.%'
        and seq > $2::bigint order by seq`,
    [w.alpha, from],
  );
}
