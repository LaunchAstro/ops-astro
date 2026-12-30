// SPDX-License-Identifier: AGPL-3.0-only
import { REFERENCE_NAMES, referencePositiveBody } from './reference-bodies.ts';
//
// The role-case matrix's positive bodies for setup's commands: custody (C31),
// the connector fleet (MP-14-7a) and standing mandates (MP-14-10a).
// `tableBody` answers these, the fixed literals (`role-case-fixed-bodies.ts`),
// team invitations (C39-T, `role-case-invitation-bodies.ts`) and C80's live
// correction (`c80-bodies.ts`)
// in one call from `role-case-positive-body.ts`, so that file stays under the
// per-file cap.

import { randomUUID } from 'node:crypto';
import type { CommandName } from '../../packages/core-wire/src/surface.ts';
import type { Answer } from './world.ts';
import { FIXED_BODIES } from './role-case-fixed-bodies.ts';
import { C80_NAMES, c80PositiveBody } from './c80-bodies.ts';
import { C35_NAMES, c35PositiveBody } from './c35-bodies.ts';
import { MEDIA_NAMES, mediaPositiveBody } from './media-bodies.ts';
import { docsBody } from './docs-recipes.ts';
import { formBody } from './form-recipes.ts';
import type { BodyContext, Prepared } from './role-case-bodies.ts';
import { invitationBody, isInvitation } from './role-case-invitation-bodies.ts';
import { archiveBody } from './role-case-access-bodies.ts';

type Body = { readonly body: Readonly<Record<string, unknown>> } | undefined;

/** What these recipes need from the world: `BodyContext`'s person and inviter. */
export interface SetupContext {
  asPerson(name: CommandName, body: Readonly<Record<string, unknown>>): Promise<Answer>;
  freshInviter?(): Promise<void>;
  /** A broken connection to repair, owner-written; absent, a made-up id is named. */
  brokenConnection?(): Promise<string>;
  /** MP-14-10a: a new client with one `ready` graduation row, owner-written. */
  readyClass?(): Promise<{ readonly clientId: string; readonly classId: string }>;
}

/** Custody (C31): the admin lists, sets a key and clears one it set. */
async function custodyBody(name: CommandName, context: SetupContext): Promise<Body> {
  switch (name) {
    case 'secret.list':
      return { body: {} };
    case 'secret.set':
      return { body: { name: 'matrix.key', value: `matrix-${randomUUID()}` } };
    case 'secret.clear': {
      const set = await context.asPerson('secret.set', {
        name: `matrix.clear-${randomUUID().slice(0, 8)}`,
        value: `matrix-${randomUUID()}`,
      });
      return {
        body: { secretId: String((set.body['detail'] as Record<string, unknown>)['secretId']) },
      };
    }
    default:
      return undefined;
  }
}

/** A fixed literal's, a setup command's, an invitation's or C80's positive body; else undefined. */
export async function tableBody(name: CommandName, context: BodyContext): Promise<Body | Prepared> {
  const fixed = FIXED_BODIES[name];
  if (fixed !== undefined) return { body: { ...fixed } };
  if (isInvitation(name)) return await invitationBody(name, context);
  if (C80_NAMES.has(name)) return await c80PositiveBody(name, context);
  if (C35_NAMES.has(name)) return await c35PositiveBody(name, context);
  if (REFERENCE_NAMES.has(name)) return await referencePositiveBody(name, context);
  if (MEDIA_NAMES.has(name)) return await mediaPositiveBody(name, context);
  // Docs (#2493): the admin's own folder and page.
  const docs = await docsBody(name, context);
  if (docs !== undefined) return docs;
  // #4204: a form of the admin's own.
  const form = await formBody(name, context);
  if (form !== undefined) return form;
  // The connector fleet (MP-14-7a): the admin reads it and starts a repair.
  if (name === 'connection.fleet' || name === 'connection.signal') return { body: {} };
  // The graduation region (MP-14-10a): the admin reads it.
  if (name === 'connection.graduation') return { body: {} };
  if (name === 'connector.repair') {
    return { body: { connectionId: (await context.brokenConnection?.()) ?? randomUUID() } };
  }
  if (MANDATE_COMMANDS.has(name)) return await mandateBody(name, context);
  const archive = await archiveBody(name, context);
  if (archive !== undefined) return archive;
  // #2345: the admin deletes a fresh task with no history.
  if (name === 'task.delete') {
    const task = await context.freshTask('a task for task.delete');
    return { body: { recordId: task.id, expectedRevision: task.revision } };
  }
  // #2351: the admin asks to delete a fresh task, or answers a request made on one first.
  if (name === 'task.request_delete') {
    const task = await context.freshTask('a task for task.request_delete');
    return { body: { recordId: task.id, expectedRevision: task.revision, reason: 'a test' } };
  }
  if (name === 'task.confirm_delete' || name === 'task.decline_delete') {
    const task = await context.freshTask(`a task for ${name}`);
    const body = { recordId: task.id, expectedRevision: task.revision };
    const asked = await context.asPerson('task.request_delete', { ...body, reason: 'a test' });
    const requestId = (asked.body['detail'] as Record<string, unknown>)['requestId'];
    return { body: { ...body, requestId } };
  }
  // Assign to AI: the admin renames an agent of their own, made first.
  if (name === 'agent.rename') {
    const made = await context.asPerson('agent.create', { name: 'An agent to rename' });
    const agentId = (made.body['detail'] as Record<string, unknown>)['agentId'];
    return { body: { agentId, name: 'A renamed agent' } };
  }
  return await custodyBody(name, context);
}

const MANDATE_COMMANDS: ReadonlySet<CommandName> = new Set([
  'mandate.file',
  'mandate.revoke',
  'graduation.promote',
  'graduation.demote',
]);

/** MP-14-10a: the admin holds `mandate:manage` and signs in with a second factor. */
async function mandateBody(name: CommandName, context: SetupContext): Promise<Body> {
  const ceiling = { amountMinor: 100, currency: 'AUD' };
  const expiresAt = new Date(Date.now() + 86_400_000).toISOString();
  const made = await context.readyClass?.();
  // Absent the hook (external-party item 3), each names a made-up id, as
  // `connector.repair` does, and sets nothing up first.
  if (made === undefined) return { body: madeUpMandateBody(name, ceiling, expiresAt) };
  const filing = { clientId: made.clientId, classes: ['social.post'], ceiling, expiresAt };
  const promoting = { classId: made.classId, ceiling, expiresAt };
  if (name === 'mandate.file') {
    return { body: { ...filing, draftId: randomUUID(), label: 'The matrix files one' } };
  }
  if (name === 'graduation.promote') return { body: promoting };
  if (name === 'graduation.demote') {
    await context.asPerson('graduation.promote', promoting);
    return { body: { classId: made.classId } };
  }
  const filed = await context.asPerson('mandate.file', {
    ...filing,
    draftId: randomUUID(),
    label: 'To be revoked',
  });
  return {
    body: { mandateId: String((filed.body['detail'] as Record<string, unknown>)['mandateId']) },
  };
}

/** A well-formed body naming a made-up client, class or mandate. */
function madeUpMandateBody(
  name: CommandName,
  ceiling: Readonly<Record<string, unknown>>,
  expiresAt: string,
): Readonly<Record<string, unknown>> {
  switch (name) {
    case 'mandate.file':
      return {
        clientId: randomUUID(),
        draftId: randomUUID(),
        classes: ['social.post'],
        ceiling,
        expiresAt,
        label: 'The matrix files one',
      };
    case 'graduation.promote':
      return { classId: randomUUID(), ceiling, expiresAt };
    case 'graduation.demote':
      return { classId: randomUUID() };
    default:
      return { mandateId: randomUUID() };
  }
}
