// SPDX-License-Identifier: AGPL-3.0-only
//
// The `client_tag` record type (#2928; spec #2924, R-CRM-4). A tag the
// business puts on its clients is a record of this type, and a client's tags
// are `tag` links from the client's record to those records, so "clients
// tagged X" is one hop. The type carries a display name and nothing else, in
// `data` with no slot (R-CRM-4 census: "Tag and service types: display name
// only, 0 slots"). It is not the task tag list (`public.tags`, MP-4-11): the
// two never meet, so a task's "Urgent" is never offered on a client.
//
// It is the `agency` preset's, as the client type is (origin `preset`). A
// business gets it with its first client tag (`client-tags.ts`), so there is
// no migration.

export const CLIENT_TAG_TYPE_KEY = 'client_tag';

/** The link type from a client's record to a tag it carries. */
export const CLIENT_TAG_LINK = 'tag';

/** The longest client tag name, after trimming, as a task tag's (0081). */
export const CLIENT_TAG_NAME_MOST = 40;
