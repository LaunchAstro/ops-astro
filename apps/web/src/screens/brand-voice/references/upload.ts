// SPDX-License-Identifier: AGPL-3.0-only
import type { CallResult } from '../../../operations/client.ts';

export interface UploadDeclaration {
  readonly originalName: string;
  readonly type: string;
  readonly byteCount: number;
  readonly digest: string;
}
export interface UploadHandle {
  readonly referenceId: string;
  readonly partBytes: number;
}
export interface UploadParts {
  readonly partBytes: number;
  readonly held: readonly { readonly partNumber: number; readonly byteCount: number }[];
  readonly signed: readonly {
    readonly partNumber: number;
    readonly url: string;
    readonly method: 'PUT';
    readonly expiresAt: string;
  }[];
}
export interface ReferenceUploads {
  readonly start: (
    file: UploadDeclaration,
    operationId: string,
  ) => Promise<CallResult<UploadHandle>>;
  readonly parts: (referenceId: string) => Promise<CallResult<UploadParts>>;
  readonly complete: (referenceId: string, operationId: string) => Promise<CallResult<unknown>>;
}
export interface UploadAttempt {
  readonly startId: string;
  readonly completeId: string;
  handle?: UploadHandle;
}
export const MAX_REFERENCE_BYTES = 25 * 1024 * 1024;
export const REFERENCE_TYPES = [
  'application/pdf',
  'image/jpeg',
  'image/png',
  'image/webp',
  'text/plain',
  'text/markdown',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
] as const;
export function uploadRefusal(
  file: Pick<File, 'size' | 'type'> & Partial<Pick<File, 'name'>>,
): string | null {
  if (file.name !== undefined && (file.name.length === 0 || file.name.length > 255))
    return 'Use a filename between 1 and 255 characters.';
  if (file.size > MAX_REFERENCE_BYTES) return 'This file is larger than 25 MB.';
  if (file.size === 0) return 'This file is empty.';
  if (!REFERENCE_TYPES.some((type) => type === file.type)) {
    return 'This file type is not supported. Use PDF, JPEG, PNG, WebP, text, Markdown, Word or PowerPoint.';
  }
  return null;
}
// oxlint-disable-next-line max-lines-per-function -- a multipart attempt advances sequential batches before its one completion
export async function uploadReference(options: {
  readonly file: File;
  readonly api: ReferenceUploads;
  readonly attempt: UploadAttempt;
  readonly fetch: typeof globalThis.fetch;
  readonly onProgress: (bytes: number) => void;
  readonly signal: AbortSignal;
  readonly isCurrent?: () => boolean;
}): Promise<void> {
  const { file, api, attempt, signal, onProgress } = options;
  const active = (): void => {
    signal.throwIfAborted();
    if (options.isCurrent?.() === false)
      throw new Error('This upload belongs to an earlier session.');
  };
  const refused = uploadRefusal(file);
  if (refused !== null) throw new Error(refused);
  active();
  const bytes = await file.arrayBuffer();
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  const digest = `sha256:${[...new Uint8Array(hash)].map((byte) => byte.toString(16).padStart(2, '0')).join('')}`;
  active();
  if (attempt.handle === undefined) {
    attempt.handle = answer(
      await api.start(
        { originalName: file.name, type: file.type, byteCount: file.size, digest },
        attempt.startId,
      ),
    );
  }
  const { referenceId, partBytes } = attempt.handle;
  active();
  if (!Number.isSafeInteger(partBytes) || partBytes <= 0)
    throw new Error('The upload could not be prepared.');
  const count = Math.ceil(file.size / partBytes);
  const held = new Map<number, number>();
  const partSize = (part: number) => Math.min(partBytes, file.size - (part - 1) * partBytes);
  const validPart = (part: number) => Number.isSafeInteger(part) && part > 0 && part <= count;
  const progress = () => onProgress([...held.values()].reduce((sum, size) => sum + size, 0));
  while (held.size < count) {
    active();
    // oxlint-disable-next-line no-await-in-loop -- re-sign each batch from what the store holds
    const parts = answer(await api.parts(referenceId));
    active();
    if (parts.partBytes !== partBytes) throw new Error('The upload parts could not be checked.');
    for (const part of parts.held) {
      if (!validPart(part.partNumber) || part.byteCount !== partSize(part.partNumber))
        throw new Error('The uploaded parts could not be checked.');
      held.set(part.partNumber, part.byteCount);
    }
    progress();
    const next = parts.signed.filter((part) => !held.has(part.partNumber));
    if (held.size === count) break;
    if (
      next.length === 0 ||
      next.length > 4 ||
      new Set(next.map((part) => part.partNumber)).size !== next.length
    )
      throw new Error('The upload could not continue. Retry to resume.');
    // oxlint-disable-next-line no-await-in-loop -- finish the whole batch before retry can inspect the store
    const sent = await Promise.allSettled(
      next.map(async (part) => {
        active();
        if (!validPart(part.partNumber)) throw new Error('The upload part could not be checked.');
        const url = new URL(part.url);
        if (
          !['http:', 'https:'].includes(url.protocol) ||
          url.username !== '' ||
          url.password !== '' ||
          part.method !== 'PUT' ||
          !Number.isFinite(Date.parse(part.expiresAt)) ||
          Date.parse(part.expiresAt) <= Date.now()
        )
          throw new Error('The upload address could not be checked.');
        const from = (part.partNumber - 1) * partBytes;
        const response = await options.fetch(url.href, {
          method: 'PUT',
          body: file.slice(from, from + partBytes),
          credentials: 'omit',
          redirect: 'error',
          referrerPolicy: 'no-referrer',
          signal,
        });
        if (!response.ok) throw new Error('The upload was interrupted. Retry to resume.');
        held.set(part.partNumber, partSize(part.partNumber));
        if (!signal.aborted) progress();
      }),
    );
    if (sent.some((part) => part.status === 'rejected'))
      throw new Error('The upload was interrupted. Retry to resume.');
  }
  active();
  answer(await api.complete(referenceId, attempt.completeId));
}

function answer<T>(result: CallResult<T>): T {
  if ('ok' in result) return result.value;
  throw new Error('The upload could not finish. Retry to resume or remove the pending file.');
}
