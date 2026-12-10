// SPDX-License-Identifier: AGPL-3.0-only
//
// What the brand voice submit race proofs share: a command sent through the envelope on a
// connection of its own, the client row held by a fixture so whatever reaches it next waits
// there, and a member who may submit for one client and nothing more. Every name is made up.

import { randomUUID } from 'node:crypto';
import { executeCommand } from '../../packages/core-commands/src/commands/envelope.ts';
import { isCommandRefusal } from '../../packages/core-commands/src/commands/refusal.ts';
import type { CommandResult } from '../../packages/core-commands/src/commands/register-store.ts';
import {
  connect,
  type BusinessId,
  type Database,
} from '../../packages/core-records/src/tenancy/database.ts';
import { enrol, grantTo, type Member } from '../commands/fixture.ts';
import { hold, type Held } from '../support/lock-waits.ts';

export const codeOf = (answer: CommandResult): string =>
  isCommandRefusal(answer) ? answer.code : 'applied';

/** A `questionnaire.submit` body under a fresh operation. */
export const submitBody = (
  clientId: string,
): { readonly command: string; readonly operationId: string; readonly clientId: string } => ({
  command: 'questionnaire.submit',
  operationId: randomUUID(),
  clientId,
});

/** A command sent by `who` through the envelope, on a connection of its own, closed after. */
export async function sendOwn(
  url: string,
  businessId: string,
  who: Member,
  body: Readonly<Record<string, unknown>>,
): Promise<CommandResult> {
  const connection = connect(url, { source: 'racer' });
  try {
    return await executeCommand(
      connection,
      businessId as BusinessId,
      who.presented,
      'api',
      body as never,
    );
  } finally {
    await connection.close();
  }
}

/** The client row held by a fixture transaction until it lets go. */
export async function holdClient(url: string, businessId: string, clientId: string): Promise<Held> {
  return await hold(url, businessId, async (tx) => {
    await tx.query('select 1 from public.clients where id = $1 for update', [clientId]);
  });
}

/** A member of the business who may submit for this one client; answers them and their grant. */
export async function submitterFor(
  database: Database,
  businessId: string,
  clientId: string,
): Promise<{ readonly member: Member; readonly grantId: string }> {
  const member = await enrol(database, businessId, `Submitter ${randomUUID().slice(0, 6)}`);
  const grantId = await database.withBusiness(
    businessId,
    async (tx) =>
      await grantTo(tx, member, 'write', { kind: 'party', id: clientId }, false, 'questionnaire'),
  );
  return { member, grantId };
}
