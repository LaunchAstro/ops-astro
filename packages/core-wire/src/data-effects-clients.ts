// SPDX-License-Identifier: AGPL-3.0-only
//
// A client's own writes' data effects (C60, #2316, #2209), spread into
// `COMMAND_EFFECTS` in `data-effects.ts`, which is at its line cap.

import type { ClientCommandName } from './surface-client-names.ts';
import { client, writing, type DataEffects } from './data-effects-types.ts';
import { READ } from './data-effects-shapes.ts';

export const CLIENT_EFFECTS: { readonly [Name in ClientCommandName]: DataEffects } = {
  'client.set_privacy': writing(client('clients')),
  'client.bind_site': writing(client('party_sites', 'party_site_pages')),
  'client.archive': writing(client('clients')),
  'client.unarchive': writing(client('clients')),
  // #2642: a client's facts, each changed field's old and new value beside them.
  'record.update': writing(client('records', 'record_field_changes')),
  'record.get': READ,
};
