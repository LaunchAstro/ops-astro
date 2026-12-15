// SPDX-License-Identifier: AGPL-3.0-only
import type { Envelope } from './request-envelope.ts';

export type ReferenceRequest = Envelope &
  (
    | {
        readonly command: 'reference.import';
        readonly clientId: unknown;
        readonly phase?: unknown;
        readonly files?: unknown;
        readonly voiceReferenceIds?: unknown;
        readonly apply?: unknown;
      }
    | {
        readonly command: 'reference.upload_start';
        readonly clientId: unknown;
        readonly originalName: unknown;
        readonly type: unknown;
        readonly byteCount: unknown;
        readonly digest: unknown;
      }
    | { readonly command: 'reference.upload_complete'; readonly referenceId: unknown }
    | { readonly command: 'reference.upload_parts'; readonly referenceId: unknown }
    | { readonly command: 'reference.remove'; readonly referenceId: unknown }
    | {
        readonly command: 'reference.annotate';
        readonly referenceId: unknown;
        readonly field: unknown;
        readonly value: unknown;
      }
  );
