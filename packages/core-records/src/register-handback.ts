// SPDX-License-Identifier: AGPL-3.0-only
//
// The refusal register's hand-back tail (the runtime contract, RUNTIME.md):
// the last rows of `register.ts`'s head, moved here unchanged to keep that
// file under the product file limit. `register.ts` spreads them straight
// after its head, so every row keeps its place in the register's order.

export const HANDBACK_ROWS = [
  // This and `CAP_BINDING_MISMATCH` are "something on this task is bound and
  // does not match" (a lineage of another task, an envelope on another cap or
  // currency), not a malformed request: re-reading the task is the way forward.
  {
    code: 'LINEAGE_NOT_ON_TASK',
    status: 409,
    meaning: 'The proposal names a lineage opened on another task',
    source: 'L4 RUNTIME.md R3',
    runtime: true,
  },
  {
    code: 'CAP_BINDING_MISMATCH',
    status: 409,
    meaning: 'The decision names a cap or a currency the task’s envelope does not hold',
    source: 'L4 RUNTIME.md R2',
    runtime: true,
  },
  // A hand-back never settles spend (R6). Since T2d the observed cost settles
  // through `task.observe`, priced from the synthetic book, and hand-back keeps
  // refusing a reported actual: the body is well formed and the caller is
  // allowed, but the field is one hand-back cannot honestly accept. Retrying
  // with a null actual is the fix, and no state has to move first, so it is a
  // 422 rather than a 409.
  {
    code: 'ACTUAL_EXPENDITURE_UNSUPPORTED',
    status: 422,
    meaning: 'The handback reports spending nothing in this head could have made',
    source: 'L4 RUNTIME.md R6',
    runtime: true,
  },
  // The successor a handback asked for is outside the bounds a settlement may
  // propose within: the cap behind the envelope, that envelope's currency, or the
  // lineage's two formal rounds (R4, T4).
  {
    code: 'SUCCESSOR_OUT_OF_BOUNDS',
    status: 409,
    meaning: 'The successor the handback proposes falls outside the purpose it was held under',
    source: 'L4 RUNTIME.md',
    runtime: true,
  },
] as const;
