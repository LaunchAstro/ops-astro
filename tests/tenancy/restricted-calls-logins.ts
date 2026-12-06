// SPDX-License-Identifier: AGPL-3.0-only
//
// #1734's part of the restricted-calls contract (20261206085000): the endings loop's settle claims
// a login provision and stamps its answer, by column. Gathered with MP-14-10a's part in
// `restricted-calls-mandates.ts` and spread into the main lists beside the rest. Apart from them
// to keep each under the line limit.

/** Update: a provision's claim (tries, updated_at) and its answer (state), nothing else. */
export const LOGIN_UPDATES = [
  {
    table: 'public.login_provisions',
    from: '20261206085000',
    columns: ['state', 'tries', 'updated_at'],
  },
] as const;
