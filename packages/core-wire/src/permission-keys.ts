// SPDX-License-Identifier: AGPL-3.0-only
//
// The permission keys a grant may carry (C32): each `collection:action` of the
// permission key catalogue (ops-astro-roadmap `CAPABILITY-SLICES.md`, FU-1-KEYS,
// 27 September 2026), and each pair the command surface already checks that the
// catalogue does not list (the reads' `task:read`, `person:read`,
// `settings:read`, `session:read`, and `preset:manage`), and `agent:assign`:
// directing every agent of the business, not only one's own (Assign to AI).
// `tag:manage` archives and unarchives a tag of the vocabulary (#2209).
// `questionnaire:read` reads a client's brand voice answers (#2715). Its pair
// `questionnaire:write` is not grantable here: a client login's acceptance
// issues it at that client alone (#2723), so no teammate is ever given it.
// `questionnaire:manage` moves a client's answers to a later questionnaire
// release and copies the voice app's answers onto clients: a person's, never
// an agent's.
// A key added to the catalogue is added here in the same change.
//
// Three keys are self-scoped, so they are never granted. Every signed-in person
// holds `account:write` and `preference:write` on their own account and
// preferences, never on another's. `credential:write`, an agent key of one's
// own, is the owner's and administrators' only (owner decision, 1 October
// 2026) and never comes through a grant. A production install gives it to the
// owner alone; an administrator holds it only where the local seed makes one,
// until role presets are built (ops-astro-roadmap #956).

const CATALOGUE: Readonly<Record<string, readonly string[]>> = {
  access: ['manage', 'share'],
  agent: ['assign'],
  automation: ['decide', 'manage'],
  billing: ['decide', 'manage', 'write'],
  chat: ['comment', 'manage'],
  connection: ['read', 'write'],
  conversation: ['read', 'write'],
  custody: ['manage'],
  docs: ['decide', 'read', 'write'],
  experiment: ['decide', 'write'],
  export: ['read'],
  finance: ['read'],
  form: ['decide', 'share', 'write'],
  gate: ['decide'],
  inbox: ['write'],
  library: ['write'],
  mandate: ['manage'],
  meeting: ['write'],
  offer: ['decide', 'share'],
  operations: ['manage', 'read'],
  person: ['read'],
  preset: ['manage'],
  privacy: ['manage'],
  proposal: ['comment', 'decide', 'write'],
  questionnaire: ['manage', 'read'],
  record: ['decide', 'manage', 'share', 'write'],
  report: ['read', 'share', 'write'],
  review: ['comment', 'decide', 'manage', 'read', 'share', 'write'],
  run: ['write'],
  session: ['read'],
  settings: ['decide', 'manage', 'read', 'write'],
  skill: ['decide', 'manage', 'read', 'write'],
  spend: ['decide'],
  tag: ['manage', 'write'],
  task: ['assign', 'comment', 'decide', 'manage', 'read', 'share', 'write'],
  time: ['write'],
};

export const SELF_SCOPED_COLLECTIONS: readonly string[] = ['account', 'credential', 'preference'];

/** Every key a grant may carry, as `collection:action`, in catalogue order (Settings ▸ Access). */
export const GRANTABLE_KEYS: readonly string[] = Object.entries(CATALOGUE).flatMap(
  ([collection, actions]) => actions.map((action) => `${collection}:${action}`),
);

/**
 * Named sets of keys given in one act on Settings ▸ Access (#2559). `staff` is
 * what a teammate works on tasks with: read and make tasks, time them, post a
 * note and mention, pick people and read Docs (register 16, widened by 28).
 * Each key is given as its own business-wide grant, through the single grant's
 * path, so each shows and revokes alone. A preset never names a self-scoped,
 * access, settings, credential, money or client-portal key, nor `task:decide`.
 */
export const ACCESS_PRESETS: Readonly<Record<string, readonly string[]>> = {
  staff: ['task:read', 'task:write', 'time:write', 'task:comment', 'person:read', 'docs:read'],
};

/** Whether a collection is one a grant may name. */
export function isGrantableCollection(collection: string): boolean {
  return Object.hasOwn(CATALOGUE, collection);
}

/** Whether `collection:action` is a key a grant may carry. */
export function isGrantableKey(collection: string, action: string): boolean {
  return isGrantableCollection(collection) && (CATALOGUE[collection] ?? []).includes(action);
}
