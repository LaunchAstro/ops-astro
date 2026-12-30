// SPDX-License-Identifier: AGPL-3.0-only
//
// The locks a business's identifier links are written under, each held to commit.
//
// `person-first-sighting`: match and create are one step (`identifier-resolution.ts`). It names the
// business and not the identifier, so batches that first-sight the same identifiers in opposite
// order queue.
//
// `person-identifiers` (#3964): a change to a contact's card (`people/contact-update.ts`) writes
// the same links as a resolution, and holds the person's row while it does. This lock is for the
// two against each other:
// - `resolveIdentifier` takes it shared before it looks at anything, so resolutions never wait for
//   each other on it;
// - a card change that carries an email or a phone takes it alone, before the client's row, so it
//   holds nothing while it waits for the batches that hold links, and no batch starts until it has
//   ended.
// No other contact write takes either lock. A new contact (`people/contacts.ts`) writes links of a
// person no other transaction can see yet, so it and a batch never hold what the other needs; the
// rest write no link. A transaction that will both resolve and change a card takes
// `lockIdentifiersForSave` first: two that held it shared would each wait for the other.

import { advisoryLock, type TenantQuery } from '../tenancy/database.ts';

const linksKey = (tx: TenantQuery): string => `person-identifiers:${tx.businessId.toLowerCase()}`;

/** Before a resolution looks at anything: shared with every other, held back by a card's save. */
export async function lockIdentifiersForResolving(tx: TenantQuery): Promise<void> {
  await advisoryLock(tx, linksKey(tx), 'shared');
}

/**
 * Before the first row of a change to a contact's card that carries an email or a phone: every
 * resolution under way in the business has ended, and none starts until this commits.
 */
export async function lockIdentifiersForSave(tx: TenantQuery): Promise<void> {
  await advisoryLock(tx, linksKey(tx));
}

/** The business's one first-sighting lock. */
export async function lockFirstSightings(tx: TenantQuery): Promise<void> {
  await advisoryLock(tx, `person-first-sighting:${tx.businessId.toLowerCase()}`);
}
