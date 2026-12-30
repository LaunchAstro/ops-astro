// SPDX-License-Identifier: AGPL-3.0-only
//
// A client's brand voice pack published (#2739; migration 20261229105000). The caller holds the
// client's lock (`holdPackClient`) before it reads the answers and files the pack was made from,
// the lock every answer, submit and reference change takes first, and keeps it to the insert, so
// nothing the pack was made from changes between the check and the row. Rows are only ever
// added: the application role may never change or remove a pack.
//
// A client's first pack is numbered 0. Those numbered 1 to 3 answer the client's request for a
// refined one, which has no command yet, so they are refused here by name.
//
// Who may reach which client is asked by the caller first; here another business's client and an
// id naming nothing are NOT_FOUND.

import { refuseCommand, type CommandRefusal } from '../register.ts';
import type { TenantQuery } from '../tenancy/database.ts';
import type { VoicePackContent } from './pack-shape.ts';
import { CLIENT_NOT_FOUND, refusing, type Refused } from './store-refusals.ts';
import { clientOf } from './voice-records.ts';

const ARCHIVED = refuseCommand(
  'CLIENT_ARCHIVED',
  ['clientId'],
  [
    'This client is archived, so no voice pack is published for it.',
    'Send client.unarchive to bring it back first.',
  ],
);

const ROUND_NOT_OPEN = refuseCommand(
  'VOICE_PACK_ROUND_NOT_OPEN',
  ['round'],
  ['Publish round 0 first; a refined round needs the client’s request for one.'],
);

const ROUND_TAKEN = refuseCommand(
  'VOICE_PACK_ROUND_TAKEN',
  ['round'],
  ['This round is already published for this client, and a published pack never changes.'],
);

/** The client locked for a publish, or why nothing may be published for it. */
export async function holdPackClient(
  tx: TenantQuery,
  clientId: string,
): Promise<CommandRefusal | undefined> {
  const client = await clientOf(tx, clientId, true);
  if (client === undefined) return CLIENT_NOT_FOUND;
  return client.archived ? ARCHIVED : undefined;
}

export interface VoicePackPublish {
  readonly clientId: string;
  readonly version: string;
  readonly round: number;
  readonly submissionId: string;
  readonly fingerprint: string;
  readonly content: VoicePackContent;
  readonly actorId: string;
  readonly operationId: string;
}

/** The pack written, under the client lock the caller holds, or refused with nothing written. */
export async function publishVoicePack(
  tx: TenantQuery,
  pack: VoicePackPublish,
): Promise<{ readonly ok: true; readonly packId: string } | Refused> {
  if (pack.round !== 0) return refusing(ROUND_NOT_OPEN);
  const [row] = await tx.query<{ readonly id: string }>(
    `insert into public.brand_voice_packs
       (business_id, client_id, questionnaire_version, round, submission_id, fingerprint, parts,
        samples, published_by_actor_id, operation_id)
     values ($1, $2::uuid, $3, $4, $5::uuid, $6, $7::text::jsonb, $8::text::jsonb, $9, $10)
     on conflict (business_id, client_id, questionnaire_version, round) do nothing
     returning id::text as id`,
    [
      tx.businessId,
      pack.clientId,
      pack.version,
      pack.round,
      pack.submissionId,
      pack.fingerprint,
      JSON.stringify(pack.content.parts),
      JSON.stringify(pack.content.samples),
      pack.actorId,
      pack.operationId,
    ],
  );
  return row === undefined ? refusing(ROUND_TAKEN) : { ok: true, packId: row.id };
}
