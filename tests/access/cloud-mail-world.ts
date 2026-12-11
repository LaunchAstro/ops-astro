// SPDX-License-Identifier: AGPL-3.0-only
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach } from 'vitest';
import { connect, type Database } from '../../packages/core-records/src/index.ts';
import type { SenderReport } from '../../packages/core-connectors/src/index.ts';
import { mailCipher, type MailCipher } from '../../packages/core-custody/src/mail-payload.ts';
import {
  createMailOutbox,
  type MailIdentity,
} from '../../packages/core-custody/src/mail-outbox.ts';
import { acquireMailPass, type MailPassLease } from '../../packages/core-custody/src/mail-store.ts';
import type { MailTransport } from '../../packages/core-custody/src/mail-dispatch.ts';
import {
  recordMailObservation,
  type MailJob,
} from '../../packages/core-custody/src/mail-authority.ts';
import { noDatabase, useClientLoginWorld, w } from './c39-c-world.ts';
import { MAIL, workerOf } from './first-password-world.ts';

export { w, noDatabase };
export const cipher: MailCipher = mailCipher(randomBytes(32).toString('base64url'));
export const identity: MailIdentity = { ...MAIL, replyTo: 'reply@example.test' };
export const sender: SenderReport = {
  ...MAIL.sender,
  subdomain: 'send.agencyastro.com',
  get checkedAt() {
    return performance.now();
  },
  get checkedWallAt() {
    return Date.now();
  },
};
export const cloud = {} as { database: Database; worker: string };

export function useCloudMailWorld(): void {
  useClientLoginWorld();
  beforeAll(async () => {
    if (noDatabase) return;
    await w.db.admin.execute(`grant ops_astro_mail to "${w.db.restrictedRole}"`);
    cloud.database = connect(w.db.restrictedUrl);
    cloud.worker = await workerOf();
  });
  beforeEach(async () => {
    if (noDatabase) return;
    await finishPreviousMail();
    await w.db.admin.execute(
      "update ops.mail_control set mode = 'off', owner_test_job = null, owner_test_address_digest = null, lease_id = null, lease_until = null, next_pass_at = now(), release_classes = '{}', day_reserved = 0",
    );
    await w.db.admin.execute('delete from ops.mail_jobs');
    await w.db.admin.execute('delete from ops.mail_events');
  });
  afterAll(async () => {
    await cloud.database?.close();
  });
}

/** End the previous scenario's fake calls before removing its retry ledger. */
async function finishPreviousMail(): Promise<void> {
  for (const business of [w.alpha, w.bravo]) {
    // oxlint-disable-next-line no-await-in-loop -- each fixture tenant has its own observations
    await cloud.database.withBusiness(business, async (tx) => {
      const jobs = await tx.query<MailJob>('select * from ops.mail_jobs');
      for (const job of jobs) {
        // Keep append-only domain observations, but do not leave prior fake calls in flight.
        // This is deliberately not a proven-unsent code that could make an old token owed again.
        // oxlint-disable-next-line no-await-in-loop
        await recordMailObservation(tx, job, { state: 'failed', evidence: 'fixture_finished' });
      }
    });
  }
}

export async function liveLease(): Promise<MailPassLease> {
  await w.db.admin.execute(
    "update ops.mail_control set mode = 'live', release_classes = '{staff,client}', release_evidence = 'made-up test' where singleton",
  );
  const lease = await acquireMailPass(cloud.database, w.alpha, Date.now() + 3000);
  if (lease === undefined) throw new Error('No test lease.');
  return lease;
}

export function stagedMail(lease: MailPassLease): typeof MAIL {
  return {
    ...MAIL,
    outbox: createMailOutbox({
      cipher,
      identity,
      workerActorId: cloud.worker,
      leaseId: lease.id,
      deadline: Date.now() + 30_000,
      staged: () => {},
    }),
  };
}

export function transport(): { provider: MailTransport; heard: string[] } {
  const heard: string[] = [];
  return {
    heard,
    provider: {
      sender: async () => await Promise.resolve(sender),
      send: async (payload) => {
        heard.push(payload);
        return await Promise.resolve({ kind: 'accepted', messageId: randomUUID() });
      },
    },
  };
}
