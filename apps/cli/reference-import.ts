// SPDX-License-Identifier: AGPL-3.0-only
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Run } from './client.ts';
import {
  openReferenceExport,
  ReferenceExportError,
  type ReferenceExport,
  type ReferenceExportFile,
} from './reference-export.ts';

import {
  referenceImportDetailSchema as receiptSchema,
  type ReferenceImportDetail,
  type ReferenceImportUpload,
} from '../../packages/core-wire/src/reference-import.ts';
export type ReferenceImportReceipt = Pick<
  ReferenceImportDetail,
  'copied' | 'waiting' | 'skipped' | 'planned' | 'refused'
> & {
  readonly applied: boolean;
  readonly totals: {
    readonly copied: number;
    /** At the store and still being checked: neither copied yet nor refused. */
    readonly waiting: number;
    readonly skipped: number;
    readonly planned: number;
    readonly refused: number;
  };
};

/** The API refused a whole call: its fixed code, never its message, names each source. */
class ImportRefused extends Error {
  readonly code: string;

  constructor(code: string) {
    super(code);
    this.code = code;
    this.name = 'ImportRefused';
  }
}

async function call(run: Run, payload: Readonly<Record<string, unknown>>) {
  const answer = await run('reference.import', { operationId: randomUUID(), ...payload });
  if (answer.status < 200 || answer.status >= 300) {
    const refusal = z
      .object({ code: z.string().regex(/^[A-Z][A-Z_]{1,63}$/u) })
      .safeParse(answer.body);
    throw new ImportRefused(refusal.success ? refusal.data.code : 'IMPORT_REFUSED');
  }
  const parsed = z.object({ detail: receiptSchema }).safeParse(answer.body);
  if (!parsed.success) throw new ReferenceExportError('IMPORT_UNAVAILABLE');
  return parsed.data.detail;
}

type Refusal = ReferenceImportDetail['refused'][number];
interface Tally {
  copied: string[];
  waiting: string[];
  skipped: string[];
  planned: string[];
  refused: Refusal[];
}
function add(tally: Tally, result: ReferenceImportDetail): void {
  tally.copied.push(...result.copied);
  tally.waiting.push(...result.waiting);
  tally.skipped.push(...result.skipped);
  tally.planned.push(...result.planned);
  tally.refused.push(...result.refused);
}
function fault(error: unknown): string {
  return error instanceof ReferenceExportError || error instanceof ImportRefused
    ? error.code
    : 'IMPORT_UNAVAILABLE';
}
async function putParts(
  upload: ReferenceImportUpload,
  bytes: Uint8Array,
  transfer: typeof fetch,
): Promise<void> {
  const count = Math.ceil(bytes.length / upload.partBytes);
  if (upload.parts.length !== count || upload.parts.some((part, at) => part.partNumber !== at + 1))
    throw new ReferenceExportError('IMPORT_UNAVAILABLE');
  for (const part of upload.parts) {
    const from = (part.partNumber - 1) * upload.partBytes;
    // oxlint-disable-next-line no-await-in-loop -- parts are sent serially within one bounded file
    const sent = await transfer(part.url, {
      method: 'PUT',
      redirect: 'error',
      signal: AbortSignal.timeout(30_000),
      body: Buffer.from(bytes.subarray(from, from + upload.partBytes)),
    });
    // oxlint-disable-next-line no-await-in-loop -- discard each response before sending the next part
    await sent.body?.cancel();
    if (!sent.ok) throw new ReferenceExportError('TRANSFER_FAILED');
  }
}
async function stage(
  run: Run,
  source: ReferenceExport,
  file: ReferenceExportFile,
  apply: boolean,
  transfer: typeof fetch,
): Promise<{ readonly result: ReferenceImportDetail; readonly staged: boolean }> {
  const bytes = source.readFile(file.voiceReferenceId);
  const result = await call(run, {
    phase: 'prepare',
    clientId: file.clientId,
    files: [file],
    apply,
  });
  const settled = [...result.skipped, ...result.waiting].includes(file.voiceReferenceId);
  if (!apply || settled || result.refused.length > 0) return { result, staged: false };
  const upload = result.uploads.find((one) => one.voiceReferenceId === file.voiceReferenceId);
  if (upload === undefined) throw new ReferenceExportError('IMPORT_UNAVAILABLE');
  await putParts(upload, bytes, transfer);
  return { result, staged: true };
}
async function finish(
  run: Run,
  clients: ReadonlyMap<string, readonly string[]>,
  tally: Tally,
): Promise<void> {
  for (const [clientId, voiceReferenceIds] of clients) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- one completion transaction per client
      add(tally, await call(run, { phase: 'complete', clientId, voiceReferenceIds, apply: true }));
    } catch (error) {
      for (const voiceReferenceId of voiceReferenceIds)
        tally.refused.push({ voiceReferenceId, code: fault(error) });
    }
  }
}
function receiptOf(tally: Tally, apply: boolean): ReferenceImportReceipt {
  return {
    applied: apply,
    ...tally,
    totals: {
      copied: tally.copied.length,
      waiting: tally.waiting.length,
      skipped: tally.skipped.length,
      planned: tally.planned.length,
      refused: tally.refused.length,
    },
  };
}
/** Reads only the export; bytes go directly to the server-signed multipart destination. */
export async function importReferenceExport(
  run: Run,
  directory: string,
  apply: boolean,
  transfer: typeof fetch = globalThis.fetch,
): Promise<{ readonly exit: number; readonly receipt: ReferenceImportReceipt }> {
  const source = openReferenceExport(directory);
  const tally: Tally = { copied: [], waiting: [], skipped: [], planned: [], refused: [] };
  const clients = new Map<string, string[]>();
  for (const entry of source.entries) {
    if (entry.kind === 'refused') {
      tally.refused.push(entry);
      continue;
    }
    const { file } = entry;
    try {
      // oxlint-disable-next-line no-await-in-loop -- stage serially before the per-client completion
      const prepared = await stage(run, source, file, apply, transfer);
      add(tally, prepared.result);
      if (prepared.staged) {
        const group = clients.get(file.clientId) ?? [];
        group.push(file.voiceReferenceId);
        clients.set(file.clientId, group);
      }
    } catch (error) {
      tally.refused.push({ voiceReferenceId: file.voiceReferenceId, code: fault(error) });
    }
  }
  await finish(run, clients, tally);
  return { exit: tally.refused.length === 0 ? 0 : 1, receipt: receiptOf(tally, apply) };
}
