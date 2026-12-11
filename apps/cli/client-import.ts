// SPDX-License-Identifier: AGPL-3.0-only
import { randomUUID } from 'node:crypto';
import { closeSync, ftruncateSync, fsyncSync, openSync, writeSync } from 'node:fs';
import { isRefusal, type CliAnswer } from './client.ts';
import { ClientCsvUnreadable, readClientCsv } from './client-csv.ts';

interface RowReceipt {
  readonly line: number;
  readonly status: 'create' | 'created' | 'exists' | 'refused' | 'unknown' | 'not_attempted';
  readonly clientId: string | null;
  readonly contactsCreated?: number;
  readonly reason?: string;
  readonly code?: string;
  readonly operationId?: string;
}

export interface ClientImportReceipt {
  readonly applied: boolean;
  readonly mappingFile: string;
  readonly rows: readonly RowReceipt[];
  readonly totals: {
    readonly rowsRead: number;
    readonly clientsCreated: number;
    readonly contactsCreated: number;
    readonly rowsMatched: number;
    readonly rowsRefused: number;
  };
}

type Run = (verb: string, payload: Readonly<Record<string, unknown>>) => Promise<CliAnswer>;

type Detail =
  | { readonly status: 'create'; readonly clientId: null; readonly contactsCreated: 0 }
  | {
      readonly status: 'created' | 'exists';
      readonly clientId: string;
      readonly contactsCreated: number;
    };

const map = (value: unknown): Readonly<Record<string, unknown>> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : {};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

// The CLI installs without node_modules; check the network answer before counting it.
function detailOf(body: unknown): Detail | undefined {
  const detail = map(map(body)['detail']);
  const status = detail['status'];
  const clientId = detail['clientId'];
  if (status === 'create' && clientId === null) return { status, clientId, contactsCreated: 0 };
  if (typeof clientId !== 'string' || !UUID.test(clientId)) return undefined;
  if (status === 'exists') return { status, clientId, contactsCreated: 0 };
  const contactsCreated = detail['contactsCreated'];
  if (status === 'created' && (contactsCreated === 0 || contactsCreated === 1)) {
    return { status, clientId, contactsCreated };
  }
  return undefined;
}

function unknownResult(
  line: number,
  operationId: string,
  exit: 3 | 4,
): { readonly receipt: RowReceipt; readonly exit: number } {
  return {
    exit,
    receipt: {
      line,
      operationId,
      status: 'unknown',
      clientId: null,
      reason: 'No confirmed answer. Re-run the file to match any client already committed.',
    },
  };
}

function totalsOf(rows: readonly RowReceipt[]): ClientImportReceipt['totals'] {
  return {
    rowsRead: rows.length,
    clientsCreated: rows.filter((row) => row.status === 'created').length,
    contactsCreated: rows.reduce((sum, row) => sum + (row.contactsCreated ?? 0), 0),
    rowsMatched: rows.filter((row) => row.status === 'exists').length,
    rowsRefused: rows.filter((row) => row.status === 'refused').length,
  };
}

function saveMapping(fd: number, receipt: unknown): void {
  ftruncateSync(fd, 0);
  writeSync(fd, JSON.stringify(receipt, null, 2), 0, 'utf8');
  fsyncSync(fd);
}

async function sendRow(
  run: Run,
  row: Readonly<Record<string, string>>,
  line: number,
  apply: boolean,
): Promise<{ readonly receipt: RowReceipt; readonly exit: number }> {
  const operationId = randomUUID();
  let answer: CliAnswer;
  try {
    answer = await run('client.import', { operationId, row, apply });
  } catch {
    return unknownResult(line, operationId, 3);
  }
  if (isRefusal(answer)) {
    const body = map(answer.body);
    const fixes = body['fixes'];
    return {
      exit: 1,
      receipt: {
        line,
        status: 'refused',
        clientId: null,
        ...(typeof body['code'] === 'string' ? { code: body['code'] } : {}),
        reason:
          Array.isArray(fixes) && fixes.every((fix): fix is string => typeof fix === 'string')
            ? fixes.join(' ')
            : 'The server refused this row.',
      },
    };
  }
  const detail = detailOf(answer.body);
  if (answer.status !== 200 || detail === undefined) {
    return unknownResult(line, operationId, 4);
  }
  return {
    exit: 0,
    receipt: {
      line,
      status: detail.status,
      clientId: detail.clientId,
      contactsCreated: detail.status === 'created' ? detail.contactsCreated : 0,
    },
  };
}

/** One row per server transaction; an uncertain answer stops the remaining writes. */
export async function importClientCsv(
  run: Run,
  path: string,
  apply: boolean,
): Promise<{
  readonly exit: number;
  readonly receipt: ClientImportReceipt;
}> {
  const input = readClientCsv(path);
  const mappingFile = `${path}.ops-import-${randomUUID()}.json`;
  let fd: number;
  try {
    // Exclusive creation refuses an existing file or symlink; the input is never overwritten.
    fd = openSync(mappingFile, 'wx', 0o600);
  } catch {
    throw new ClientCsvUnreadable('cannot create the private mapping file beside the CSV');
  }
  const rows: RowReceipt[] = [];
  let exit = 0;
  try {
    for (const item of input) {
      if (exit >= 3) {
        rows.push({ line: item.line, status: 'not_attempted', clientId: null });
      } else if (item.error === undefined) {
        // oxlint-disable-next-line no-await-in-loop -- each row has its own committed result
        const sent = await sendRow(run, item.row, item.line, apply);
        rows.push(sent.receipt);
        exit = Math.max(exit, sent.exit);
      } else {
        rows.push({ line: item.line, status: 'refused', clientId: null, reason: item.error });
        exit = Math.max(exit, 1);
      }
      // Keep completed mappings even if a later request or the process fails.
      saveMapping(fd, { applied: apply, rows });
    }
    const receipt = {
      applied: apply,
      mappingFile,
      rows,
      totals: totalsOf(rows),
    };
    saveMapping(fd, receipt);
    return { exit, receipt };
  } finally {
    closeSync(fd);
  }
}
