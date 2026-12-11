// SPDX-License-Identifier: AGPL-3.0-only
import type { BusinessId, Database } from '../../core-records/src/index.ts';
import { dispatchMailJob, type MailDispatchSettings } from './mail-dispatch.ts';
import { prepareCloudMail } from './mail-prepare.ts';
import {
  acquireMailPass,
  claimMailJob,
  expireMailPayloads,
  finishMailPass,
  type MailPassLease,
} from './mail-store.ts';
import { reconcileMailEvents } from './mail-events.ts';

/** Every SQL statement, including preparation's existing broker calls, inherits the pass deadline. */
function bounded(database: Database, deadline: number): Database {
  return {
    ...database,
    withBusiness: async (business, work, options = {}) =>
      await database.withBusiness(business, work, {
        ...options,
        deadline: Math.min(deadline, options.deadline ?? deadline),
      }),
  };
}

interface MailRunOptions extends MailDispatchSettings {
  readonly database: Database;
  readonly businesses: readonly BusinessId[];
  readonly pace?: () => Promise<void>;
}

/** One minute's work. No timers or detached promises survive the request. */
export async function runCloudMail(options: MailRunOptions): Promise<void> {
  const deadline = Date.now() + 45_000;
  const database = bounded(options.database, deadline);
  const [first] = options.businesses;
  if (first === undefined) return;
  for (const business of options.businesses) {
    // oxlint-disable-next-line no-await-in-loop -- cleanup also runs while delivery is off
    await database.withBusiness(business, expireMailPayloads, {
      deadline: Math.min(deadline, Date.now() + 3000),
    });
    // oxlint-disable-next-line no-await-in-loop
    await reconcileMailEvents(database, business, Math.min(deadline, Date.now() + 3000));
  }
  const lease = await acquireMailPass(database, first, Math.min(deadline, Date.now() + 3000));
  if (lease === undefined) return;
  const sorted = [...options.businesses].toSorted();
  const after = lease.cursor === null ? 0 : sorted.findIndex((id) => id > lease.cursor!);
  const split = Math.max(0, after);
  const businesses = [...sorted.slice(split), ...sorted.slice(0, split)];
  let cursor = first;
  try {
    const sender = await options.provider.sender();
    if (!sender.verified || sender.mock || sender.subdomain !== 'send.agencyastro.com') return;
    if (lease.mode === 'live')
      await preparePass(database, businesses, lease, options, sender, deadline);
    cursor = await dispatchPass(database, businesses, lease, options, sender, deadline, first);
  } finally {
    await finishMailPass(options.database, first, lease, cursor);
  }
}

async function preparePass(
  database: Database,
  businesses: readonly BusinessId[],
  lease: MailPassLease,
  options: MailRunOptions,
  sender: Awaited<ReturnType<MailDispatchSettings['provider']['sender']>>,
  deadline: number,
): Promise<void> {
  let staged = 0;
  for (const business of businesses) {
    if (staged >= 20 || Date.now() + 15_000 >= deadline) break;
    // oxlint-disable-next-line no-await-in-loop
    const [worker] = await database.withBusiness(
      business,
      async (tx) =>
        await tx.query<{ id: string }>(
          `select id from public.actors where business_id = $1 and kind = 'worker' and active order by id limit 1`,
          [business],
        ),
    );
    if (worker === undefined) continue;
    // oxlint-disable-next-line no-await-in-loop
    staged += await prepareCloudMail({
      database,
      business,
      workerActorId: worker.id,
      cipher: options.cipher,
      identity: options.identity,
      sender,
      leaseId: lease.id,
      classes: lease.classes,
      deadline: deadline - 15_000,
      limit: Math.min(20 - staged, Math.max(4, Math.ceil(20 / businesses.length))),
    });
  }
}

async function dispatchPass(
  database: Database,
  businesses: readonly BusinessId[],
  lease: MailPassLease,
  options: MailRunOptions,
  sender: Awaited<ReturnType<MailDispatchSettings['provider']['sender']>>,
  deadline: number,
  first: BusinessId,
): Promise<BusinessId> {
  let sent = 0;
  let cursor = first;
  while (sent < 20 && Date.now() + 3000 < deadline) {
    let found = false;
    for (const business of businesses) {
      if (sent >= 20 || Date.now() + 3000 >= deadline) break;
      // oxlint-disable-next-line no-await-in-loop
      const job = await claimMailJob(
        database,
        business,
        lease,
        Math.min(deadline, Date.now() + 3000),
      );
      if (job === undefined) continue;
      found = true;
      cursor = business;
      // oxlint-disable-next-line no-await-in-loop
      await dispatchMailJob(
        database,
        business,
        lease,
        job,
        options,
        sender,
        Math.min(deadline - 1000, Date.now() + 10_000),
      );
      sent += 1;
      // One request per second leaves room below the provider's default two-per-second limit.
      // oxlint-disable-next-line no-await-in-loop
      await (options.pace?.() ??
        new Promise<void>((resolve) => {
          setTimeout(resolve, 1000);
        }));
    }
    if (!found) break;
  }
  return cursor;
}
