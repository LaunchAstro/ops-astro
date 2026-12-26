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

const referenceStatuses = ['pending', 'waiting', 'ready', 'refused', 'removing'] as const;
export interface ReferenceSummary extends ReferenceNotes {
  readonly referenceId: string;
  readonly clientId: string;
  readonly originalName: string;
  readonly type: string;
  readonly byteCount: number;
  /** `unknown` is a state of a newer server's: its file is listed, and nothing is done with it here. */
  readonly status: (typeof referenceStatuses)[number] | 'unknown';
  /** Why a refused file was refused, in the server's word. */
  readonly refusal?: string;
  /** Since when a waiting file is being checked. */
  readonly waitingSince?: string;
  readonly uploadedBy: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}
/** Whether a file may be uploaded now: a pause holds new files alone, off holds every link. */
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
type Listed = Omit<ReferenceSummary, 'status'> & { readonly status: string };
const known = (row: Listed): ReferenceSummary => ({
  ...row,
  status: referenceStatuses.find((status) => status === row.status) ?? 'unknown',
});

/** The list, or null where it is not one. A state unknown here is one file's, never the list's. */
function readList(value: unknown, clientId: string): ReferenceListResult | null {
  if (!object(value) || value['clientId'] !== clientId || !validRows(value['references'], clientId))
    return null;
  const uploads = value['uploads'];
  return {
    clientId,
    // An older server says nothing of it, and answers a start itself.
    uploads: uploads === 'off' || uploads === 'paused' ? uploads : 'open',
    references: value['references'].map((row) => known(row)),
  };
}

function validRows(value: unknown, clientId: string): value is readonly Listed[] {
  if (!Array.isArray(value)) return false;
  return value.every(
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
        'status',
      ].every((key) => text(row[key])) &&
      ['refusal', 'waitingSince'].every((key) => row[key] === undefined || text(row[key])) &&
      Number.isSafeInteger(row['byteCount']) &&
      Number(row['byteCount']) > 0 &&
      ['writing', 'visual', 'brand_asset', 'other'].includes(String(row['kind'])) &&
      ['keep', 'partly', 'move_away', 'unsure'].includes(String(row['direction'])) &&
      ['current', 'dated', 'moved_on', 'unsure'].includes(String(row['currentFit'])),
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
      const value = readList(answer.value, clientId);
      return value === null ? unreadable : { ok: true, value };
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
