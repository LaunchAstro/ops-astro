// SPDX-License-Identifier: AGPL-3.0-only
import type { TenantQuery } from '../../../core-records/src/index.ts';
import type { CommandRequest } from './requests.ts';
import type { CommandResult } from './register-store.ts';
import { refuseCommand } from './refusal.ts';

export type ImportCommand = CommandRequest & {
  readonly command: 'client.create' | 'record.create' | 'record.update' | 'record.link';
};
export type ImportCommandRunner = (request: ImportCommand) => Promise<CommandResult>;

const ALLOWED = new Set(['client.create', 'record.create', 'record.update', 'record.link']);

/** Releasing this wrapper also removes nested envelope savepoints, including on a refusal. */
export function importCommandRunner(
  tx: TenantQuery,
  run: ImportCommandRunner,
): ImportCommandRunner {
  return async (request) => {
    if (!ALLOWED.has(request.command)) {
      return refuseCommand(
        'FIELD_VALUE_INVALID',
        ['command'],
        ['This command is not part of a client import.'],
      );
    }
    await tx.query('savepoint client_import_step');
    const result = await run(request);
    await tx.query('release savepoint client_import_step');
    return result;
  };
}
