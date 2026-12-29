// SPDX-License-Identifier: AGPL-3.0-only
//
// A plan refusal as the hosted call ends in it (#2134): `present()` names the last prepare's
// refusal, and the broker releases it unsent and ends the attempt `cancelled` in that code
// (`broker-stop.ts`). A token file open to other users is a store failure to the task.

export type PlanRefusal =
  | 'SUBSCRIPTION_SIGN_IN_NEEDED'
  | 'SUBSCRIPTION_REFRESH_FAILED'
  | 'SUBSCRIPTION_STORE_FAILED'
  | 'SUBSCRIPTION_TOKEN_FILE_OPEN';

export type UnsentPlan = Exclude<PlanRefusal, 'SUBSCRIPTION_TOKEN_FILE_OPEN'>;

export const unsentOf = (code: PlanRefusal): UnsentPlan =>
  code === 'SUBSCRIPTION_TOKEN_FILE_OPEN' ? 'SUBSCRIPTION_STORE_FAILED' : code;
