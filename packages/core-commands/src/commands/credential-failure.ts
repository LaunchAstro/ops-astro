// SPDX-License-Identifier: AGPL-3.0-only
//
// A credential write that raises rolls its attempt back. Record the failed
// attempt in a fresh transaction, only while this business still admits the
// credential. Reads and export-limit refusals are not failed writes.

import {
  resolveAgentCredential,
  type BusinessId,
  type Database,
} from '../../../core-records/src/index.ts';
import { declarationOf } from '../../../core-wire/src/index.ts';
import { writeAuditEvent } from './audit.ts';
import { lapsedSince } from './credential-not-live.ts';
import { describeFault } from './describe-fault.ts';
import { failedDigest } from './envelope.ts';
import { hasIdentity, type UncheckedRequest } from './requests.ts';

/** Thrown inside the transaction so an answer over the export limit applies nothing. */
export class ExportLimitReached extends Error {}

interface Presented {
  readonly credential: string;
  readonly now: Date;
}

/** The original fault always wins, including when its audit write also fails. */
export async function recordCredentialFailure(
  database: Database,
  businessId: BusinessId,
  call: Presented,
  request: UncheckedRequest,
  original: unknown,
): Promise<void> {
  if (original instanceof ExportLimitReached) return;
  try {
    if (declarationOf(request.command).kind === 'read') return;
    await database.withBusiness(businessId, async (tx) => {
      const standing = await resolveAgentCredential(tx, call.credential, call.now);
      if (standing === 'not-live') return;
      // Resolution holds access and the credential row. Only time can change
      // its standing during the audit wait; take that event back if it lapses.
      await tx.query('savepoint credential_failure');
      await writeAuditEvent(tx, {
        actorId: standing.agentActorId,
        command: request.command,
        operationId: hasIdentity(request) ? request.operationId : null,
        outcome: 'failed',
        payloadDigest: failedDigest({ businessId, actorId: standing.agentActorId }, request),
      });
      if ((await lapsedSince(standing.credentialId)(tx)) !== undefined) {
        await tx.query('rollback to savepoint credential_failure');
      }
    });
  } catch (secondary) {
    console.warn(
      `executeCredentialCommand: the failed attempt at ${request.command} could not be ` +
        `recorded (${describeFault(secondary)}); the attempt itself failed with ` +
        describeFault(original),
    );
  }
}
