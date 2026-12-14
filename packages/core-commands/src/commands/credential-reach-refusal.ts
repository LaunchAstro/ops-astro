// SPDX-License-Identifier: AGPL-3.0-only

import type { CommandName } from '../../../core-wire/src/index.ts';
import { refuseCommand, type CommandRefusal } from './refusal.ts';

const CLIENT_CONTENT_READS: ReadonlySet<CommandName> = new Set([
  'client.list',
  'record.get',
  'docs.tree',
  'docs.page',
  'reference.list',
]);

/** Standing credentials have no server-bound model provider, so client content stays closed. */
export function credentialReachRefusal(
  command: CommandName,
  inReach: boolean,
): CommandRefusal | undefined {
  if (CLIENT_CONTENT_READS.has(command)) {
    return refuseCommand(
      'CLIENT_MODEL_USE_OFF',
      [],
      ['This agent credential has no trusted model provider for client content.'],
    );
  }
  if (inReach) return undefined;
  return refuseCommand(
    'DELEGATION_EXCLUDES_OPERATION',
    [command],
    [
      'An agent credential reads, adds and comments on tasks, proposes changes and asks what it may do, within the keys it was issued for.',
      'Every other operation belongs to a person.',
    ],
  );
}
