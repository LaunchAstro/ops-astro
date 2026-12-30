// SPDX-License-Identifier: AGPL-3.0-only
//
// New client onboarding's command names (C41-A), part of `CommandName` (`command-names.ts`, which
// is at its line cap). In a file that imports nothing, as `surface-bin-names.ts` is.

/** Start one, record a step's result, set a stopped one going again (#4239), and read one. */
export type OnboardingCommandName =
  'onboarding.start' | 'onboarding.step_result' | 'onboarding.restart' | 'onboarding.read';
