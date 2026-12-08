// SPDX-License-Identifier: AGPL-3.0-only
//
// A client's own writes (C60 privacy, #2316 site, #2209 archive, #2642 facts), spread into
// `handlers.ts`'s table, which is at its line cap.

import type { Handler } from './handler-types.ts';
import { setClientArchived } from './client-archive.ts';
import { setClientPrivacy } from './client-privacy-write.ts';
import { bindClientSite } from './site-bind-write.ts';
import { updateRecord } from './record-update.ts';

export const CLIENT_HANDLERS: {
  readonly [
    K in
      | 'client.set_privacy'
      | 'client.bind_site'
      | 'client.archive'
      | 'client.unarchive'
      | 'record.update'
  ]: Handler<K>;
} = {
  'client.set_privacy': setClientPrivacy,
  'client.bind_site': bindClientSite,
  'client.archive': setClientArchived,
  'client.unarchive': setClientArchived,
  'record.update': async (tx, context, request) => await updateRecord(tx, context, request),
};
