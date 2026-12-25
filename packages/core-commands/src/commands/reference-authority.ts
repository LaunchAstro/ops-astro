// SPDX-License-Identifier: AGPL-3.0-only
import {
  refuseCommand,
  subjectsOf,
  type CommandRefusal,
  type TenantQuery,
  type ReferenceJudge,
} from '../../../core-records/src/index.ts';
import type { CommandContext } from './context.ts';
import { endedAfterWaits } from './live-correction-standing.ts';

/** The refusal of a reference command on an installation with no media store. */
export const storeOff = (): CommandRefusal =>
  refuseCommand('MEDIA_STORE_OFF', [], ['The operator must configure reference storage.']);

export const referenceJudge =
  (tx: TenantQuery, context: CommandContext): ReferenceJudge =>
  async (clientId) =>
    (await endedAfterWaits(tx, {
      partyId: clientId,
      covering: {
        subjects: subjectsOf(context.session),
        collection: 'questionnaire',
        action: 'write',
      },
    })) ?? (await context.standsNow?.());
