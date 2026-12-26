// SPDX-License-Identifier: AGPL-3.0-only
//
// An installation may have no media store set up. Every command that would ask one then answers
// `MEDIA_STORE_OFF`: a review's media in words for whoever uploads, a client's references in
// words for the operator. A reference command answers it only once its caller's authority has
// been asked. No database: a stub answers each statement with one row (`command-stub.ts`).

import { describe, expect, it } from 'vitest';
import {
  abandonUpload,
  completeUpload,
  startUpload,
  uploadParts,
} from '../../packages/core-commands/src/commands/media-commands.ts';
import { removeClientReference } from '../../packages/core-commands/src/commands/reference-remove.ts';
import { replayReferenceUpload } from '../../packages/core-commands/src/commands/reference-replay.ts';
import {
  completeReference,
  referenceParts,
  startReference,
} from '../../packages/core-commands/src/commands/reference-upload.ts';
import type { TenantQuery } from '../../packages/core-records/src/index.ts';
import { context, ID, stub } from './command-stub.ts';

const DIGEST = `sha256:${'a'.repeat(64)}`;
const answered = (fix: string) => ({ code: 'MEDIA_STORE_OFF', names: [], fixes: [fix] });

type Command = (tx: TenantQuery) => Promise<unknown>;

const OF_A_REVIEW: readonly (readonly [string, Command])[] = [
  [
    'start',
    async (tx) =>
      await startUpload(tx, context, {
        command: 'media.upload_start',
        taskId: ID,
        kind: 'pdf',
        type: 'application/pdf',
        byteCount: 10,
        codec: null,
        digest: DIGEST,
      } as never),
  ],
  [
    'parts',
    async (tx) =>
      await uploadParts(tx, context, {
        command: 'media.upload_parts',
        assetId: ID,
        want: 1,
      } as never),
  ],
  [
    'complete',
    async (tx) =>
      await completeUpload(tx, context, {
        command: 'media.upload_complete',
        assetId: ID,
      } as never),
  ],
  [
    'abandon',
    async (tx) =>
      await abandonUpload(tx, context, { command: 'media.upload_abandon', assetId: ID } as never),
  ],
];

const OF_REFERENCES: readonly (readonly [string, Command])[] = [
  [
    'start',
    async (tx) =>
      await startReference(tx, context, {
        command: 'reference.upload_start',
        clientId: ID,
        originalName: 'voice.pdf',
        type: 'application/pdf',
        byteCount: 10,
        digest: DIGEST,
      } as never),
  ],
  [
    'complete',
    async (tx) =>
      await completeReference(tx, context, {
        command: 'reference.upload_complete',
        referenceId: ID,
      } as never),
  ],
];

const OF_AN_ASKED_REFERENCE: readonly (readonly [string, Command])[] = [
  [
    'parts',
    async (tx) =>
      await referenceParts(tx, context, {
        command: 'reference.upload_parts',
        referenceId: ID,
      } as never),
  ],
  [
    'remove',
    async (tx) =>
      await removeClientReference(tx, context, {
        command: 'reference.remove',
        referenceId: ID,
      } as never),
  ],
  [
    'an upload sent again',
    async (tx) =>
      await replayReferenceUpload(
        tx,
        context.session,
        { detail: { referenceId: ID } } as never,
        'reference.upload_start',
      ),
  ],
];

const pending = (grant: boolean) => stub({ grant, delegation: false }, { status: 'pending' }).tx;

/** A command's refusal, whether it hands it back whole or as an outcome's. */
const refusalOf = (answer: unknown): unknown =>
  (answer as { readonly refusal?: unknown }).refusal ?? answer;

const REFERENCE_WORDS = answered('The operator must configure reference storage.');

describe('with no media store set up', () => {
  it.each(OF_A_REVIEW)(
    "%s of a review's media says nothing can be uploaded",
    async (_, command) => {
      expect(refusalOf(await command(pending(true)))).toMatchObject(
        answered('This installation has no media store set up yet, so nothing can be uploaded.'),
      );
    },
  );

  it.each([...OF_REFERENCES, ...OF_AN_ASKED_REFERENCE])(
    '%s of a client reference sends the reader to the operator',
    async (_, command) => {
      expect(refusalOf(await command(pending(true)))).toMatchObject(REFERENCE_WORDS);
    },
  );

  it.each(OF_AN_ASKED_REFERENCE)(
    '%s of a client reference says nothing of the store to a caller whose grant ended',
    async (_, command) => {
      expect(refusalOf(await command(pending(false)))).not.toMatchObject({
        code: 'MEDIA_STORE_OFF',
      });
    },
  );
});
