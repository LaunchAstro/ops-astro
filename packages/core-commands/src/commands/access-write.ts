// SPDX-License-Identifier: AGPL-3.0-only
//
// C32 (CS-2.15): the client record and grants on Settings ▸ Access.
//
// - `client.create`, the tracked action `record created (client)` under
//   `record:write`: a client of this business by name.
// - `access.grant`, the tracked action `grant changed` under `access:manage`:
//   a person of this business given a catalogue key over the whole business
//   or one client of it.
// - `access.grant_preset`, the same tracked action (#2559): a staff member of
//   this business given each key of a preset (`ACCESS_PRESETS`) over the whole
//   business, in one act. Each key goes through `access.grant`'s own check and
//   path under the one access lock, so the preset gives nothing a single grant
//   could not, and a refusal part-way rolls every key back with the envelope's
//   savepoint.
// - `access.revoke`, the same tracked action: any live grant of the business
//   (`authority-controls.ts`, `revokeGrantOnAccess`).
//
// None is an agent's. Each field is refused `FIELD_VALUE_INVALID` naming the
// field alone: a refusal never repeats what was sent. The applied detail
// carries ids and nothing else, so a client's name never reaches the audit
// chain or the operation register.

import {
  CLIENT_NAME_MOST,
  createClient,
  grantAccess,
  isStaff,
  isUuid,
  type Action,
} from '../../../core-records/src/index.ts';
import type { TenantQuery } from '../../../core-records/src/index.ts';
import {
  ACCESS_PRESETS,
  isGrantableKey,
  SELF_SCOPED_COLLECTIONS,
} from '../../../core-wire/src/index.ts';
import { finishClientCreation } from './client-create-lifecycle.ts';
import { lockAccessAsManager } from './authority-controls.ts';
import type { CommandContext } from './context.ts';
import { applied, refused, type HandlerOutcome } from './outcome.ts';
import { refuseCommand } from './refusal.ts';
import type { CommandRequest } from './requests.ts';

type Request<K extends CommandRequest['command']> = CommandRequest & { readonly command: K };

const ACTIONS: readonly string[] = [
  'read',
  'comment',
  'write',
  'assign',
  'decide',
  'share',
  'manage',
];

const FIXES: Readonly<Record<string, readonly string[]>> = {
  name: [`Name the client in 1 to ${String(CLIENT_NAME_MOST)} characters.`],
  holderId: ['Name the person who is to hold the grant by their identifier.'],
  clientId: ['Name one client by its identifier, or send null for the whole business.'],
  collection: ['Name a collection of the permission key catalogue.'],
  action: ['Name an action the permission key catalogue holds for that collection.'],
  preset: ['Name a preset of Settings ▸ Access: staff.'],
};

const invalid = (field: string): HandlerOutcome =>
  refused(refuseCommand('FIELD_VALUE_INVALID', [field], FIXES[field] ?? []));

export async function createClientRecord(
  tx: TenantQuery,
  context: CommandContext,
  request: Request<'client.create'>,
): Promise<HandlerOutcome> {
  const { name } = request;
  if (typeof name !== 'string') return invalid('name');
  const trimmed = name.trim();
  if (trimmed.length === 0 || trimmed.length > CLIENT_NAME_MOST) return invalid('name');
  const made = await createClient(tx, trimmed, context.session.actorId);
  if (!made.ok) return refused(made.refusal);
  return await finishClientCreation(tx, context, request, made.value);
}

export async function grantOnAccess(
  tx: TenantQuery,
  context: CommandContext,
  request: Request<'access.grant'>,
): Promise<HandlerOutcome> {
  const { holderId, collection, action } = request;
  const clientId = request.clientId ?? null;
  if (typeof holderId !== 'string' || !isUuid(holderId)) return invalid('holderId');
  if (clientId !== null && (typeof clientId !== 'string' || !isUuid(clientId))) {
    return invalid('clientId');
  }
  const key = checkedKey(collection, action);
  if (!key.ok) return key.refusal;
  // The access lock, then the caller's manage right asked again under it: a
  // revocation that committed while this waited gives nothing (#443).
  const lost = await lockAccessAsManager(tx, context);
  if (lost !== undefined) return lost;
  const given = await grantAccess(
    tx,
    {
      personId: holderId.toLowerCase(),
      collection: key.collection,
      action: key.action,
      clientId: clientId === null ? null : clientId.toLowerCase(),
    },
    context.session.actorId,
  );
  if (!given.ok) return refused(given.refusal);
  return applied(given.value, null, { grantId: given.value });
}

/**
 * #2559: each key of a preset given to a staff member of this business over the
 * whole business, by `access.grant`'s own key check and grant path, under the
 * same lock and the caller's manage right asked again under it. A key already
 * held as a live root grant answers that grant, so twice is once.
 */
export async function grantPresetOnAccess(
  tx: TenantQuery,
  context: CommandContext,
  request: Request<'access.grant_preset'>,
): Promise<HandlerOutcome> {
  const { holderId, preset } = request;
  if (typeof holderId !== 'string' || !isUuid(holderId)) return invalid('holderId');
  const keys =
    typeof preset === 'string' && Object.hasOwn(ACCESS_PRESETS, preset)
      ? ACCESS_PRESETS[preset]
      : undefined;
  if (keys === undefined) return invalid('preset');
  const checked = keys.map((key) => {
    const [collection, action] = key.split(':');
    return checkedKey(collection, action);
  });
  const pairs = checked.filter((key) => key.ok);
  if (pairs.length !== keys.length) return invalid('preset');
  const lost = await lockAccessAsManager(tx, context);
  if (lost !== undefined) return lost;
  const personId = holderId.toLowerCase();
  // Asked under the lock `access.end` takes: a client's person or an agent is never staff.
  if (!(await isStaff(tx, personId))) {
    return refused(
      refuseCommand(
        'NOT_FOUND',
        ['holderId'],
        [
          'No staff member of this business carries that identifier.',
          'Read access.read for what is here.',
        ],
      ),
    );
  }
  const grantIds: string[] = [];
  for (const { collection, action } of pairs) {
    // One key after another under the one lock: the order is the preset's.
    // oxlint-disable-next-line no-await-in-loop
    const given = await grantAccess(
      tx,
      { personId, collection, action, clientId: null },
      context.session.actorId,
    );
    if (!given.ok) return refused(given.refusal);
    grantIds.push(given.value);
  }
  return applied(null, null, { holderId: personId, grantIds });
}

type CheckedKey =
  | { readonly ok: true; readonly collection: string; readonly action: Action }
  | { readonly ok: false; readonly refusal: HandlerOutcome };

/** `access.grant`'s key check: a catalogue key, never a self-scoped one. */
function checkedKey(collection: unknown, action: unknown): CheckedKey {
  const no = (field: string): CheckedKey => ({ ok: false, refusal: invalid(field) });
  if (typeof collection !== 'string' || SELF_SCOPED_COLLECTIONS.includes(collection)) {
    return no('collection');
  }
  if (typeof action !== 'string' || !ACTIONS.includes(action)) return no('action');
  if (!isGrantableKey(collection, action)) {
    return no(hasAnyKey(collection) ? 'action' : 'collection');
  }
  return { ok: true, collection, action: action as Action };
}

/** Whether the catalogue holds any key on this collection. */
function hasAnyKey(collection: string): boolean {
  return ACTIONS.some((action) => isGrantableKey(collection, action));
}
