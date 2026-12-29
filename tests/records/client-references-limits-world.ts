// SPDX-License-Identifier: AGPL-3.0-only
//
// #3187: how the upload limit cases send a start under limits of their own, and read its answer.

import { randomUUID } from 'node:crypto';
import { withMediaStore } from '../../packages/core-commands/src/index.ts';
import type { CommandResult } from '../../packages/core-commands/src/commands/register-store.ts';
import { isCommandRefusal } from '../../packages/core-commands/src/commands/refusal.ts';
import {
  QUOTAS,
  createQuotaGate,
  withQuotaScope,
  type MediaUploadLimits,
} from '../../packages/core-records/src/identity/quota.ts';
import { declarationOf } from '../../packages/core-wire/src/index.ts';
import { MEDIA_STORE } from '../acceptance/media-envelope.ts';
import { harness } from '../authority/c32-clients-world.ts';
import { enrol, grantTo, type Member } from '../commands/fixture.ts';
import { sendOwn } from './brand-voice-submit-racers.ts';
import { startBody } from './client-references-world.ts';

const LOOSE: MediaUploadLimits = {
  windowMs: 3_600_000,
  actor: 1000,
  person: 1000,
  business: 1000,
  businessBytesPerDay: 1024 ** 3,
};

export type Body = Readonly<Record<string, unknown>>;

/** `who`'s command under `limits`, on a connection of its own, with the store stand-in. */
export async function sendUnder(
  limits: Partial<MediaUploadLimits>,
  who: Member,
  body: Body,
  business: string = harness.world.alpha,
): Promise<CommandResult> {
  const gate = createQuotaGate({ limits: { ...QUOTAS, mediaUploads: { ...LOOSE, ...limits } } });
  return await withQuotaScope(
    gate,
    async () =>
      await withMediaStore(
        MEDIA_STORE,
        async () => await sendOwn(harness.world.db.appUrl, business, who, body),
      ),
  );
}

export const startOf = (id: string): Body => ({
  command: 'reference.upload_start',
  ...startBody(id),
});

export const answerOf = (result: CommandResult): unknown =>
  isCommandRefusal(result) ? [result.code, ...result.names] : 'applied';

export const over = (holder: string): readonly string[] => [
  'QUOTA_EXCEEDED',
  'mediaUploads',
  holder,
];

/** A fresh person of `business` who may write the questionnaire at each of `clients`. */
export async function uploader(clients: readonly string[], business?: string): Promise<Member> {
  const at = business ?? harness.world.alpha;
  const who = await enrol(harness.world.db.app, at, `Uploader ${randomUUID().slice(0, 6)}`);
  await harness.world.db.app.withBusiness(at, async (tx) => {
    for (const id of clients)
      // oxlint-disable-next-line no-await-in-loop -- one grant, then the next, in one transaction
      await grantTo(tx, who, 'write', { kind: 'party', id }, false, 'questionnaire');
  });
  return who;
}

/** A media start the administrator may make, on a fresh task of a client's. */
export async function mediaStart(): Promise<Body> {
  const prepared = await harness.positiveBody(declarationOf('media.upload_start'));
  if (!('body' in prepared)) throw new Error('no body for a media start');
  return { operationId: randomUUID(), ...prepared.body, command: 'media.upload_start' };
}
