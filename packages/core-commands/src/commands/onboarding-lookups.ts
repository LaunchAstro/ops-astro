// SPDX-License-Identifier: AGPL-3.0-only
//
// Where the door asks the commands on an onboarding's step, spread into `prepare.ts`'s
// TARGET_LOOKUPS (moved out for that file's line cap): at the client of the step's task while
// that is the onboarding's client (C41-A). An id that resolves to nothing is asked of the
// business, so a foreign and a fabricated id answer alike.

import { holderOf, type Lookup } from './review-lookups.ts';

const STEP_HOLDER = holderOf(
  `select 'party' as kind, r.uuid_7 as id
     from public.onboarding_steps s
     join public.onboardings o on o.business_id = s.business_id and o.id = s.onboarding_id
     join public.records r on r.business_id = s.business_id and r.id = s.task_id
    where s.business_id = $1 and s.task_id = $2 and r.uuid_7 = o.client_id`,
);

export const ONBOARDING_TARGET_LOOKUPS: Readonly<
  Record<'onboarding.step_result' | 'onboarding.restart', Lookup>
> = {
  'onboarding.step_result': ['recordId', STEP_HOLDER],
  // #4239: a restart names the stopped step's task, asked the same way.
  'onboarding.restart': ['recordId', STEP_HOLDER],
};
