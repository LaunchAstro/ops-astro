// SPDX-License-Identifier: AGPL-3.0-only
//
// The matrix's recipe for a restart (#4239), apart from `role-case-onboarding.ts` for its line cap.
// A harness, not a suite: nothing here runs on its own.

import type { BodyContext } from './role-case-bodies.ts';

/** The step failed twice, so its onboarding stopped; the restart names its task. */
export async function stopAt(
  context: BodyContext,
  recordId: string,
): Promise<Record<string, unknown>> {
  const failed = { recordId, outcome: 'failed', result: 'the matrix failed it' };
  await context.asPerson('onboarding.step_result', failed);
  await context.asPerson('onboarding.step_result', failed);
  return { recordId };
}
