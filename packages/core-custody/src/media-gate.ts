// SPDX-License-Identifier: AGPL-3.0-only
//
// The hosted media gate's entry into custody (`apps/media-gate/`, #4003): the
// media store calls custody builds and signs, the check of a key pair's entry,
// and the types a sender is written to. Nothing of the broker, the database or
// Node's sockets, so the gate loads none (cruiser `index-only` and
// `media-gate-takes-its-entry-only`).

export { parseCredentials, type StoredCredential } from './credentials.ts';
export { OBJECT_GRACE_MS, type ObjectOutcome } from './custody-object.ts';
export { objectReply } from './object-message.ts';
export { isInt, MOST_AHEAD_MS } from './object-operands.ts';
export type { ObjectReply, ObjectRequest, ObjectSender } from './object-send.ts';
