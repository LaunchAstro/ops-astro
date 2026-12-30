// SPDX-License-Identifier: AGPL-3.0-only
//
// Onboarding's way into the records package (C41-A); the package index re-exports it whole.

export {
  ONBOARDING_TEMPLATES,
  offeredTemplates,
  stepTaskTitle,
  type OnboardingTemplate,
} from './template.ts';
export * from './onboardings.ts';
export { readOnboarding, type OnboardingRead } from './read.ts';
export { closeStepMove, parkRestoredSteps, raiseStepMoves, reparkStepMove } from './moves.ts';
