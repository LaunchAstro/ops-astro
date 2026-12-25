// SPDX-License-Identifier: AGPL-3.0-only
import {
  subjectsOf,
  type TenantQuery,
  type ReferenceJudge,
} from '../../../core-records/src/index.ts';
import type { CommandContext } from './context.ts';
import { endedAfterWaits } from './live-correction-standing.ts';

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
