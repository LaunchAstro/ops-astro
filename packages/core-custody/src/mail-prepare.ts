// SPDX-License-Identifier: AGPL-3.0-only
import {
  catalogue,
  EMAIL_SEND,
  emailAdapter,
  type SenderReport,
} from '../../core-connectors/src/index.ts';
import type { BusinessId, Database } from '../../core-records/src/index.ts';
import type { Broker } from './broker-types.ts';
import type { Custody } from './custody.ts';
import { deliverDue, deliverOwedInvitations } from './email-worker.ts';
import { preparePasswordResets } from './broker-reset-link.ts';
import { deliverOwedPasswordLinks } from './broker-password-link.ts';
import { createMailOutbox, MailQueueStopped, type MailIdentity } from './mail-outbox.ts';
import type { MailCipher } from './mail-payload.ts';
import type { EmailTiming } from './email-timing.ts';
import { prepareOwnerRecoveryMail } from './owner-recovery-mail.ts';

/** Preparation can reserve only. Any accidental attempt to use the old send path fails closed. */
function queueBroker(): Broker {
  const custody: Custody = {
    pid: 0,
    dispatch: () => Promise.reject(new Error('The mail preparation path cannot dispatch.')),
    describe: async () => await Promise.resolve(null),
    stderr: () => '',
    raw: async () => await Promise.resolve({}),
    kill: () => {},
    stop: async () => {},
  };
  return {
    custody,
    operations: catalogue([EMAIL_SEND]),
    providers: new Map([[EMAIL_SEND.provider, { build: emailAdapter, price: () => 0 }]]),
    routes: [
      {
        key: 'email',
        reach: 'cloud',
        provider: EMAIL_SEND.provider,
        credentialRef: 'cloud-mail',
        credentialKind: 'api_key',
        installation: 'here',
        ceiling: EMAIL_SEND.concurrency,
      },
    ],
    installation: 'here',
    audit: async () => {},
  };
}

interface MailPreparation {
  readonly database: Database;
  readonly business: BusinessId;
  readonly workerActorId: string;
  readonly cipher: MailCipher;
  readonly identity: MailIdentity;
  readonly sender: SenderReport;
  readonly leaseId: string;
  readonly deadline: number;
  readonly limit: number;
  readonly classes: readonly string[];
}

/** Bounded discovery reuses the existing broker paths and their checks. */
export async function prepareCloudMail(options: MailPreparation): Promise<number> {
  let count = 0;
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), Math.max(0, options.deadline - Date.now()));
  const outbox = createMailOutbox({
    ...options,
    staged: () => {
      count += 1;
      if (count >= options.limit) stop.abort();
    },
  });
  const timing: EmailTiming = {
    broker: queueBroker(),
    mail: {
      ...options.identity,
      sender: options.sender,
      outbox,
      maxBatchItems: 100,
      recipientClasses: options.classes,
    },
    preferences: { mock: false, choice: async () => await Promise.resolve('daily_batch') },
  };
  const args = [options.database, options.business, options.workerActorId, timing] as const;
  try {
    // Each class gets room in every pass. A large invitation backlog cannot starve inbox mail.
    for (const run of [
      async () => await prepareOwnerRecoveryMail(...args, stop.signal),
      async () => await deliverOwedInvitations(...args, stop.signal, 5),
      async () => await deliverOwedPasswordLinks(...args, stop.signal, 5),
      async () => await preparePasswordResets(...args, stop.signal, 5),
      async () => await deliverDue(...args, 'at_once', stop.signal, 5),
      async () => await deliverDue(...args, 'daily', stop.signal, 5),
    ]) {
      if (stop.signal.aborted) break;
      try {
        // oxlint-disable-next-line no-await-in-loop -- the global pass has a fixed preparation budget
        await run();
      } catch (error) {
        if (!(error instanceof MailQueueStopped)) throw error;
      }
    }
  } finally {
    clearTimeout(timer);
  }
  return count;
}
