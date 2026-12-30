// SPDX-License-Identifier: AGPL-3.0-only
// One client's onboarding part way (#4201): a step done, one a teammate's move,
// the rest waiting. Every name is made up.
import type {
  OnboardingReadResult,
  OnboardingStepView,
  OnboardingView,
} from '../../packages/core-wire/src/index.ts';
import { HARBOUR, NATHAN } from './made-up-access.ts';

const step = (
  key: string,
  phase: string,
  title: string,
  kind: OnboardingStepView['kind'],
  more: Partial<OnboardingStepView> = {},
): OnboardingStepView => ({
  key,
  taskId: `t-${key}`,
  title: `${phase}: ${title}`,
  phase,
  kind,
  dependsOn: [],
  state: 'blocked',
  failures: 0,
  ownerPersonId: null,
  result: null,
  ...more,
});

/** The same client before its onboarding, for someone who may start one from either template. */
export const NOT_STARTED: OnboardingReadResult = {
  ok: true,
  clientId: HARBOUR.clientId,
  clientName: HARBOUR.name,
  onboarding: null,
  templates: [
    {
      key: 'standard',
      version: 1,
      title: 'New client onboarding',
      phases: ['Kick-off', 'Access'],
      tasks: 4,
    },
    { key: 'site-only', version: 2, title: 'Site only', phases: ['Site'], tasks: 1 },
  ],
  mayRecord: false,
  mayRestart: false,
};

export const ONBOARDING: OnboardingReadResult & { readonly onboarding: OnboardingView } = {
  ok: true,
  clientId: HARBOUR.clientId,
  clientName: HARBOUR.name,
  onboarding: {
    onboardingId: 'o-harbour',
    templateKey: 'standard',
    templateVersion: 1,
    state: 'running',
    steps: [
      step('welcome-email', 'Kick-off', 'Draft the welcome email', 'agent', {
        state: 'done',
        result: 'Drafted from the sales notes: three goals, two open questions.',
      }),
      step('kickoff-call', 'Kick-off', 'Hold the kick-off call', 'person', {
        dependsOn: ['welcome-email'],
        state: 'ready',
        ownerPersonId: NATHAN.personId,
      }),
      step('access-grant', 'Access', 'Client grants access to their accounts', 'client', {
        dependsOn: ['kickoff-call'],
      }),
      step('access-check', 'Access', 'Check each account can be reached', 'agent', {
        dependsOn: ['access-grant'],
      }),
    ],
  },
  templates: [],
  mayRecord: false,
  mayRestart: false,
};
