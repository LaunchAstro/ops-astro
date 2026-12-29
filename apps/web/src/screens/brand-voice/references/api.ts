// SPDX-License-Identifier: AGPL-3.0-only
import {
  COMMAND_SURFACE,
  type CommandName,
} from '../../../../../../packages/core-wire/src/index.ts';
import {
  READ_NAMES,
  type CallResult,
  type NotARead,
  type OperationsClient,
} from '../../../operations/client.ts';
import type { NoteField, ReferenceNotes } from './notes.tsx';
import type { ReferenceUploads, UploadHandle, UploadParts } from './upload.ts';

const referenceStatuses = ['pending', 'ready', 'removing'] as const;
export interface ReferenceSummary extends ReferenceNotes {
  readonly referenceId: string;
  readonly clientId: string;
  readonly originalName: string;
  readonly type: string;
  readonly byteCount: number;
  readonly status: (typeof referenceStatuses)[number];
  readonly uploadedBy: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}
/** Whether a file may be uploaded now, as the server says it with the list. */
export type UploadsState = 'open' | 'paused' | 'off';
export interface ReferenceListResult {
  readonly clientId: string;
  readonly uploads: UploadsState;
  readonly references: readonly ReferenceSummary[];
}
export interface ReferenceDownload {
  readonly referenceId: string;
  readonly url: string;
  readonly method: 'GET';
  readonly expiresAt: string;
}
export interface ReferencesApi extends ReferenceUploads {
  readonly list: () => Promise<CallResult<ReferenceListResult>>;
  readonly annotate: (
    referenceId: string,
    field: NoteField,
    value: string,
    operationId: string,
  ) => Promise<CallResult<unknown>>;
  readonly signRead: (referenceId: string) => Promise<CallResult<ReferenceDownload>>;
  readonly remove: (referenceId: string, operationId: string) => Promise<CallResult<unknown>>;
}

const unavailable = {
  unavailable: true,
  because: 'References are not available on this installation yet.',
} as const;
const unreadable = {
  unavailable: true,
  because: 'The API answered with reference details this screen could not read.',
} as const;
const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;
const text = (value: unknown): value is string => typeof value === 'string';
/** An older server says nothing of uploads, and answers a start itself. */
const uploadsOf = (value: unknown): UploadsState =>
  value === 'off' || value === 'paused' ? value : 'open';
function validList(
  value: unknown,
  clientId: string,
): value is Omit<ReferenceListResult, 'uploads'> & { readonly uploads?: unknown } {
  if (!object(value) || value['clientId'] !== clientId || !Array.isArray(value['references']))
    return false;
  return value['references'].every(
    (row: unknown) =>
      object(row) &&
      row['clientId'] === clientId &&
      [
        'referenceId',
        'originalName',
        'type',
        'kind',
        'direction',
        'currentFit',
        'likes',
        'dislikes',
        'desiredChanges',
        'uploadedBy',
        'createdAt',
        'updatedAt',
      ].every((key) => text(row[key])) &&
      Number.isSafeInteger(row['byteCount']) &&
      Number(row['byteCount']) > 0 &&
      ['writing', 'visual', 'brand_asset', 'other'].includes(String(row['kind'])) &&
      ['keep', 'partly', 'move_away', 'unsure'].includes(String(row['direction'])) &&
      ['current', 'dated', 'moved_on', 'unsure'].includes(String(row['currentFit'])) &&
      referenceStatuses.some((status) => row['status'] === status),
  );
}

/** Undeclared API operations stay unavailable. */
// oxlint-disable-next-line max-lines-per-function -- one adapter declares the seven operations on the reference port
export function referencesApi(client: OperationsClient, clientId: string): ReferencesApi {
  const read = async <T>(name: string, body: Record<string, unknown>): Promise<CallResult<T>> => {
    const declared = READ_NAMES.find((held) => held === name);
    return declared === undefined ? unavailable : await client.read<T>(declared, body);
  };
  const write = async (
    name: string,
    body: Record<string, unknown>,
    operationId: string,
  ): Promise<CallResult<unknown>> => {
    const declared = COMMAND_SURFACE.find((held) => held.name === name && held.kind === 'write');
    if (declared === undefined) return unavailable;
    // The declaration, rather than a raw URL or caller cast, admits this write to the shared client.
    return await client.mutate(declared.name as NotARead<CommandName>, body, { operationId });
  };
  const detail = async <T>(
    result: Promise<CallResult<unknown>>,
    valid: (value: unknown) => value is T,
  ): Promise<CallResult<T>> => {
    const answer = await result;
    if (!('ok' in answer)) return answer;
    const value = object(answer.value) ? answer.value['detail'] : undefined;
    return valid(value) ? { ok: true, value } : unreadable;
  };
  return {
    list: async () => {
      const answer = await read<unknown>('reference.list', { clientId });
      if (!('ok' in answer)) return answer;
      const { value } = answer;
      if (!validList(value, clientId)) return unreadable;
      return { ok: true, value: { ...value, uploads: uploadsOf(value.uploads) } };
    },
    start: (file, operationId) =>
      detail(
        write('reference.upload_start', { clientId, ...file }, operationId),
        (value): value is UploadHandle =>
          object(value) &&
          text(value['referenceId']) &&
          Number.isSafeInteger(value['partBytes']) &&
          Number(value['partBytes']) > 0,
      ),
    parts: (referenceId) =>
      detail(
        write('reference.upload_parts', { referenceId }, client.newOperationId()),
        (value): value is UploadParts =>
          object(value) &&
          Number.isSafeInteger(value['partBytes']) &&
          Number(value['partBytes']) > 0 &&
          Array.isArray(value['held']) &&
          value['held'].every(
            (part: unknown) =>
              object(part) &&
              Number.isSafeInteger(part['partNumber']) &&
              Number.isSafeInteger(part['byteCount']),
          ) &&
          Array.isArray(value['signed']) &&
          value['signed'].every(
            (part: unknown) =>
              object(part) &&
              Number.isSafeInteger(part['partNumber']) &&
              text(part['url']) &&
              part['method'] === 'PUT' &&
              text(part['expiresAt']),
          ),
      ),
    complete: (referenceId, operationId) =>
      write('reference.upload_complete', { referenceId }, operationId),
    annotate: (referenceId, field, value, operationId) =>
      write('reference.annotate', { referenceId, field, value }, operationId),
    signRead: (referenceId) => read('reference.sign_read', { referenceId }),
    remove: (referenceId, operationId) => write('reference.remove', { referenceId }, operationId),
  };
}
