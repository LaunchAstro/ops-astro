// SPDX-License-Identifier: AGPL-3.0-only
//
// S0-5: time tracking's data effects (MP-4-6), spread into `COMMAND_EFFECTS` (`data-effects.ts`,
// at its line cap). Time entries hold the task's id. `time.running` (#636) reads the caller's own
// running entry and writes only its audit.

import { client, writing, type DataEffects } from './data-effects-types.ts';
import { READ } from './data-effects-shapes.ts';

type TimeName = 'time.start' | 'time.stop' | 'time.log' | 'time.set_note' | 'time.delete';

export const TIME_EFFECTS: {
  readonly [Name in TimeName | 'time.running' | 'time.team']: DataEffects;
} = {
  'time.start': writing(client('time_entries')),
  'time.stop': writing(client('time_entries')),
  'time.log': writing(client('time_entries')),
  'time.set_note': writing(client('time_entries')),
  'time.delete': writing(client('time_entries')),
  'time.running': READ,
  // Who is timing what now, for an owner or admin (#3660, Q77): read only.
  'time.team': READ,
};
