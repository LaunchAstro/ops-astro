// SPDX-License-Identifier: AGPL-3.0-only
import {
  subjectsOf,
  type TenantQuery,
  type ReferenceJudge,
} from '../../../core-records/src/index.ts';
import type { CommandContext } from './context.ts';
import { endedRefusal, standsAfterWaits } from './live-correction-standing.ts';

export const referenceJudge =
  (tx: TenantQuery, context: CommandContext): ReferenceJudge =>
  async (clientId) => {
    const stood = await standsAfterWaits(tx, {
      partyId: clientId,
      covering: {
        subjects: subjectsOf(context.session),
        collection: 'questionnaire',
        action: 'write',
      },
    });
    return stood === 'stands' ? await context.standsNow?.() : endedRefusal(stood, false);
  };
