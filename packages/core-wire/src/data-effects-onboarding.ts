// SPDX-License-Identifier: AGPL-3.0-only
//
// S0-5: C41-A's data effects, set_party's and restore's included, spread into `COMMAND_EFFECTS` (moved whole for the line cap).

import type { CommandName } from './command-names.ts';
import { business, client, writing, type DataEffects } from './data-effects-types.ts';
import { READ, TASK } from './data-effects-shapes.ts';

type OnboardingCommand = Extract<
  CommandName,
  'record.create' | 'task.set_party' | 'task.restore' | `onboarding.${string}`
>;

export const ONBOARDING_EFFECTS: { readonly [Name in OnboardingCommand]: DataEffects } = {
  // C41-A: the client row, its step tasks, a result comment, and the inbox item parking a step with its owner.
  // #2644: or a client's contact, their person, addresses and link. #2646: or a service
  // or a client's tag, the preset's type coming with the business's first.
  'record.create': writing([
    ...client('clients', 'records', 'people', 'person_identifiers', 'record_links'),
    ...business('record_types', 'field_defs'),
  ]),
  // A step task moved to another client is no longer anyone's move.
  'task.set_party': writing([...TASK.writes, ...client('inbox_items')]),
  // A step that opened while its task was in the trash is parked with its owner on restore.
  'task.restore': writing([...TASK.writes, ...client('inbox_items')]),
  'onboarding.start': writing(
    client('records', 'record_unique_values', 'onboardings', 'onboarding_steps', 'inbox_items'),
  ),
  'onboarding.step_result': writing(
    client('records', 'onboardings', 'onboarding_steps', 'inbox_items'),
  ),
  'onboarding.restart': writing(
    client('records', 'onboardings', 'onboarding_steps', 'inbox_items'),
  ),
  'onboarding.read': READ,
};
