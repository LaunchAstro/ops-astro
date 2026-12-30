// SPDX-License-Identifier: AGPL-3.0-only
import type { CallResult, Unavailable, WireRefusal } from '../../../operations/client.ts';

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
type PendingUpload = Omit<UploadDeclaration, 'digest'> & Pick<UploadHandle, 'referenceId'>;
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
  startRefused?: true;
  completion?: 'sent' | 'refused';
}

type ReferenceFailure = Exclude<UploadFailure, 'archived' | 'missing' | 'paused'>;
export type UploadStatus = 'busy' | Exclude<ReferenceFailure, 'interrupted'>;
export interface UploadControls {
  readonly newOperationId: () => string;
  readonly refreshing?: boolean;
  readonly attemptFor?: (referenceId: string, initial?: UploadAttempt) => UploadAttempt;
  readonly uploadStatus?: ReadonlyMap<string, UploadStatus>;
  readonly onStatus?: (referenceId: string, status: UploadStatus | null) => void;
}

export function nextUploadAttempt(
  newId: () => string,
  previous?: UploadAttempt | null,
): UploadAttempt {
  if (!previous) return { startId: newId(), completeId: newId() };
  // Explicit refusals are recorded against their operation ID, just like successes: a start the
  // store refused would only be refused again under the same one.
  const { completion, startRefused, ...attempt } = previous;
  const next: UploadAttempt = startRefused ? { ...attempt, startId: newId() } : attempt;
  if (completion === 'refused') return { ...next, completeId: newId() };
  return completion === undefined ? next : { ...next, completion };
}

export async function finishUpload(api: ReferenceUploads, id: string, attempt: UploadAttempt) {
  // A reply can be lost after commit. Ready references no longer accept parts requests.
  attempt.completion = 'sent';
  const result = await api.complete(id, attempt.completeId);
  if ('refused' in result) attempt.completion = 'refused';
  return result;
}

export const uploadMessages = {
  denied: "You don't have permission to upload reference files.",
  archived: 'This client is archived.',
  missing: 'The upload or its client could not be found.',
  limited: 'Too many files have been uploaded for now. Try again later.',
  paused: 'Uploads are paused. Your files so far are safe.',
  unavailable: 'Uploads are not available yet.',
  rejected: 'Remove this pending file and upload a new copy.',
  interrupted: 'The upload was interrupted. Retry to resume.',
};
export type UploadFailure = keyof typeof uploadMessages | 'closed';
type UploadOutcome = 'uploaded' | UploadFailure;

function startFailure(result: WireRefusal | Unavailable): UploadFailure {
  if ('refused' in result) {
    if (result.code === 'CLIENT_ARCHIVED') return 'archived';
    if (result.code === 'NOT_FOUND') return 'missing';
    // Holds a new upload alone: one that was begun can still be finished.
    if (result.code === 'UPLOADS_PAUSED') return 'paused';
    // An upload limit's refusal is kept under its start, so sending that start again repeats it.
    if (result.code === 'QUOTA_EXCEEDED' && result.names[0] === 'mediaUploads') return 'limited';
  }
  return uploadFailure(result);
}

export function referenceNeedsRefresh(result: CallResult<unknown>): boolean {
  return (
    'refused' in result &&
    ['NOT_FOUND', 'SCOPE_NOT_GRANTED', 'UPLOAD_NOT_OPEN', 'REFERENCE_NOT_READY'].includes(
      result.code,
    )
  );
}

export function uploadFailure(result: WireRefusal | Unavailable): ReferenceFailure {
  if (!('refused' in result)) return 'interrupted';
  if (result.code === 'SCOPE_NOT_GRANTED') return 'denied';
  if (referenceNeedsRefresh(result)) return 'closed';
  switch (result.code) {
    case 'MEDIA_STORE_OFF':
      return 'unavailable';
    case 'TYPE_MISMATCH':
    case 'UPLOAD_MISMATCH':
    case 'UPLOAD_GONE':
      return 'rejected';
    default:
      return 'interrupted';
  }
}

export const MAX_REFERENCE_BYTES = 25 * 1024 * 1024;
/** Each type a file may have, with the word a reader knows it by. */
const TYPE_WORDS: ReadonlyMap<string, string> = new Map([
  ['application/pdf', 'PDF'],
  ['image/jpeg', 'Picture'],
  ['image/png', 'Picture'],
  ['image/webp', 'Picture'],
  ['text/plain', 'Text'],
  ['text/markdown', 'Text'],
  ['application/msword', 'Word'],
  ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'Word'],
  ['application/vnd.ms-powerpoint', 'PowerPoint'],
  ['application/vnd.openxmlformats-officedocument.presentationml.presentation', 'PowerPoint'],
]);
export const REFERENCE_TYPES: readonly string[] = [...TYPE_WORDS.keys()];

/** A file's type and size as a person says them, such as `PDF · 2 KB`. */
export function fileWords(file: { readonly type: string; readonly byteCount: number }): string {
  const kb = Math.max(1, Math.round(file.byteCount / 1024));
  const size = kb < 1024 ? `${String(kb)} KB` : `${String(Math.round(kb / 102.4) / 10)} MB`;
  return `${TYPE_WORDS.get(file.type) ?? 'File'} · ${size}`;
}

export function uploadRefusal(
  file: Pick<File, 'size' | 'type'> & Partial<Pick<File, 'name'>>,
  resume: PendingUpload | null = null,
): string | null {
  if (file.name !== undefined && (file.name.length === 0 || file.name.length > 255))
    return 'Use a filename between 1 and 255 characters.';
  if (file.size > MAX_REFERENCE_BYTES) return 'This file is larger than 25 MB.';
  if (file.size === 0) return 'This file is empty.';
  if (!TYPE_WORDS.has(file.type)) {
    return 'This file type is not supported. Use PDF, JPEG, PNG, WebP, text, Markdown, Word or PowerPoint.';
  }
  if (
    resume !== null &&
    (file.name !== resume.originalName ||
      file.size !== resume.byteCount ||
      file.type !== resume.type)
  )
    return 'Choose the same file to resume this upload.';
  return null;
}
// oxlint-disable-next-line max-lines-per-function -- a multipart attempt advances sequential batches before its one completion
export async function uploadReference(options: {
  readonly file: File;
  readonly resume?: PendingUpload | null;
  readonly api: ReferenceUploads;
  readonly attempt: UploadAttempt;
  readonly onStarted?: (referenceId: string) => UploadAttempt | UploadFailure;
  readonly fetch: typeof globalThis.fetch;
  readonly onProgress: (bytes: number) => void;
  readonly signal: AbortSignal;
  readonly isCurrent?: () => boolean;
}): Promise<UploadOutcome> {
  const { file, api, attempt, fetch, signal, onProgress } = options;
  const active = (): void => {
    signal.throwIfAborted();
    if (options.isCurrent?.() === false)
      throw new Error('This upload belongs to an earlier session.');
  };
  const refused = uploadRefusal(file, options.resume);
  if (refused !== null) throw new Error(refused);
  active();
  let current = attempt;
  const complete = async (id: string): Promise<UploadOutcome> => {
    active();
    const result = await finishUpload(api, id, current);
    active();
    return 'ok' in result ? 'uploaded' : uploadFailure(result);
  };
  let referenceId = attempt.handle?.referenceId ?? options.resume?.referenceId;
  if (referenceId === undefined) {
    const bytes = await file.arrayBuffer();
    const hash = await crypto.subtle.digest('SHA-256', bytes);
    const digest = `sha256:${[...new Uint8Array(hash)].map((byte) => byte.toString(16).padStart(2, '0')).join('')}`;
    active();
    const started = await api.start(
      { originalName: file.name, type: file.type, byteCount: file.size, digest },
      attempt.startId,
    );
    active();
    if ('refused' in started) attempt.startRefused = true;
    if (!('ok' in started)) return startFailure(started);
    attempt.handle = started.value;
    referenceId = started.value.referenceId;
    const recovered = options.onStarted?.(referenceId);
    if (typeof recovered === 'string') return recovered;
    current = recovered ?? attempt;
  }
  if (current.completion === 'sent') return complete(referenceId);
  const held = new Map<number, number>();
  const progress = () => onProgress([...held.values()].reduce((sum, size) => sum + size, 0));
  for (;;) {
    active();
    // oxlint-disable-next-line no-await-in-loop -- re-sign each batch from what the store holds
    const result = await api.parts(referenceId);
    active();
    // The store knows no such upload: it may have joined the file already in a finish whose answer
    // was lost. Only the finish can tell that from a file that is not there.
    if ('refused' in result && result.code === 'UPLOAD_GONE') return complete(referenceId);
    if (!('ok' in result)) return uploadFailure(result);
    const parts = result.value;
    current.handle ??= { referenceId, partBytes: parts.partBytes };
    const { partBytes } = current.handle;
    if (!Number.isSafeInteger(partBytes) || partBytes <= 0 || parts.partBytes !== partBytes)
      throw new Error('The upload parts could not be checked.');
    const count = Math.ceil(file.size / partBytes);
    const partSize = (part: number) => Math.min(partBytes, file.size - (part - 1) * partBytes);
    const validPart = (part: number) => Number.isSafeInteger(part) && part > 0 && part <= count;
    for (const part of parts.held) {
      if (!validPart(part.partNumber) || part.byteCount !== partSize(part.partNumber))
        throw new Error('The uploaded parts could not be checked.');
      held.set(part.partNumber, part.byteCount);
    }
    progress();
    if (held.size === count) break;
    const next = parts.signed.filter((part) => !held.has(part.partNumber)).slice(0, 4);
    if (next.length === 0 || new Set(next.map((part) => part.partNumber)).size !== next.length)
      throw new Error('The upload could not continue. Retry to resume.');
    // oxlint-disable-next-line no-await-in-loop -- finish the whole batch before retry can inspect the store
    const sent = await Promise.allSettled(
      next.map(async (part) => {
        active();
        if (!validPart(part.partNumber)) throw new Error('The upload part could not be checked.');
        const from = (part.partNumber - 1) * partBytes;
        const size = partSize(part.partNumber);
        const body = await file.slice(from, from + size).arrayBuffer();
        active();
        if (body.byteLength !== size) throw new Error('The upload part could not be read.');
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
        const response = await fetch(url.href, {
          method: 'PUT',
          body,
          credentials: 'omit',
          redirect: 'error',
          referrerPolicy: 'no-referrer',
          signal,
        });
        active();
        if (!response.ok) throw new Error('The upload was interrupted. Retry to resume.');
        held.set(part.partNumber, size);
        progress();
      }),
    );
    if (sent.some((part) => part.status === 'rejected')) {
      active();
      throw new Error('The upload was interrupted. Retry to resume.');
    }
    if (held.size === count) break;
  }
  return complete(referenceId);
}
