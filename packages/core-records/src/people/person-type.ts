// SPDX-License-Identifier: AGPL-3.0-only
//
// The `person` record type (CS-7.10, register 37). A person record shares the
// `people` row's id: the row stays the identity anchor (the name, logins,
// memberships, actors) and the record holds the person card's configurable
// lines, drawn from these field definitions so a preset can add more without
// a code change (RC-1, RC-21). Email and phone are not fields: they are
// observed identifiers on `person_identifiers` (RC-2). Role, period and the
// main mark are on the contact link (R-CRM-4). None is slotted: the census
// shows a person card's lines are shown, never filtered.
//
// The migration `20261208090000_contact_links` writes the same rows for every
// business installed before it; `installTaskSpine` writes them for a new one.

import type { SpineField } from '../tasks/spine.ts';

export const PERSON_TYPE_KEY = 'person';

const GENERIC = { writeMode: 'generic', owningOperations: [], escalatingOperation: null } as const;

/** The person card's lines, in the order the card shows them. */
export const PERSON_FIELDS: readonly SpineField[] = [
  { key: 'job_title', label: 'Job title', valueType: 'text', slot: null, ...GENERIC },
  { key: 'how_to_reach', label: 'How to reach them', valueType: 'text', slot: null, ...GENERIC },
  // An https address of the picture; uploading one waits on file storage.
  { key: 'photo', label: 'Photo', valueType: 'text', slot: null, ...GENERIC },
];
