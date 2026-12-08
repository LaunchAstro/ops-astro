// SPDX-License-Identifier: AGPL-3.0-only
//
// The `service` record type (#2646; CS-7.7, R-CRM-4 finding 3). A service the
// business sells is a record of this type, and a client's services are
// `service` links from the client's record to those records, so "clients
// with service X" is one hop. The type carries a display name and nothing
// else, in `data` with no slot (R-CRM-4 census: "Tag and service types:
// display name only, 0 slots"); the book's Services column sorts on a
// worker-stored label rollup later (U68), not on this.
//
// It is the `agency` preset's, as the client type is (origin `preset`), never
// the task spine's: a business that keeps no clients has none. The migration
// `20261208180000_service_type` writes it for each business that has the
// client type; any other business gets it with the first service it makes
// (`createService`).

export const SERVICE_TYPE_KEY = 'service';

/** The link type from a client's record to a service it takes. */
export const SERVICE_LINK = 'service';

/** The longest service name, after trimming. */
export const SERVICE_NAME_MOST = 120;
