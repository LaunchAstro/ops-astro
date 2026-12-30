// SPDX-License-Identifier: AGPL-3.0-only
//
// The world of the forms made in the app (#4204): two businesses, people who may change a form,
// may read one, or hold the right at one client alone, and a form's commands sent as they are.
// Every name and address is made up.

import { randomUUID } from 'node:crypto';
import { expect } from 'vitest';
import { isCommandRefusal } from '../../packages/core-commands/src/commands/refusal.ts';
import type { CommandResult } from '../../packages/core-commands/src/commands/register-store.ts';
import { executeRead } from '../../packages/core-commands/src/reads/execute.ts';
import type { BusinessId } from '../../packages/core-records/src/index.ts';
import type { FormGetResult, FormView } from '../../packages/core-wire/src/index.ts';
import { WHOLE_FORM } from '../acceptance/form-recipes.ts';
import { grantTo, type Member } from '../commands/fixture.ts';
import { outcomeOf, timeWorld, WHOLE, type TimeWorld } from '../commands/time-world.ts';

export let w: TimeWorld;

/**
 * Ada and Noah may change forms; the task-only member may read the settings; the client-A member
 * holds `manage` at one client alone; bravo's owner may change bravo's.
 */
export async function openFormsWorld(part: string): Promise<void> {
  w = await timeWorld(part);
  await w.db.app.withBusiness(w.alpha, async (tx) => {
    for (const member of [w.ada, w.noah]) {
      // oxlint-disable-next-line no-await-in-loop -- one transaction, one grant at a time
      await grantTo(tx, member, 'manage', WHOLE, false, 'settings');
      // oxlint-disable-next-line no-await-in-loop -- one transaction, one grant at a time
      await grantTo(tx, member, 'read', WHOLE, false, 'settings');
    }
    await grantTo(tx, w.taskOnly, 'read', WHOLE, false, 'settings');
    await grantTo(tx, w.clientA, 'manage', { kind: 'party', id: randomUUID() }, false, 'settings');
  });
  await w.db.app.withBusiness(w.bravo, async (tx) => {
    await grantTo(tx, w.bravoOwner, 'manage', WHOLE, false, 'settings');
    await grantTo(tx, w.bravoOwner, 'read', WHOLE, false, 'settings');
  });
}

export async function closeFormsWorld(): Promise<void> {
  await w?.db.drop();
}

export type Body = Record<string, unknown>;
type Command = Body & { readonly command: string };

export const run = async (
  member: Member,
  body: Body,
  business: BusinessId = w.alpha,
): Promise<CommandResult> => await w.as(business, member, body);

export const detail = (answer: CommandResult): Record<string, unknown> => {
  if (isCommandRefusal(answer)) {
    throw new Error(`refused ${answer.code} ${answer.names.join(' ')}`);
  }
  return answer.detail as Record<string, unknown>;
};

export const make = async (name = 'Contact us'): Promise<string> =>
  String(detail(await run(w.ada, { command: 'form.create', name }))['formId']);

export const save = (
  formId: string,
  expectedRevision: number,
  change: Body = {},
  name = 'Contact us',
): Command => ({
  command: 'form.save_draft',
  formId,
  expectedRevision,
  name,
  draft: { ...WHOLE_FORM, ...change },
});

export const publish = (formId: string, expectedRevision: number): Command => ({
  command: 'form.publish',
  formId,
  expectedRevision,
});

/** A form published once, its draft at revision 2. */
export const published = async (): Promise<string> => {
  const formId = await make();
  detail(await run(w.ada, save(formId, 1)));
  detail(await run(w.ada, publish(formId, 2)));
  return formId;
};

export const read = async (
  member: Member,
  request: Body,
  business: BusinessId = w.alpha,
): ReturnType<typeof executeRead> =>
  await executeRead(w.db.app, business, member.presented, request as never);

export const formOf = async (formId: string): Promise<FormView> => {
  const answer = await read(w.ada, { read: 'form.get', formId });
  if (isCommandRefusal(answer)) throw new Error(`refused ${answer.code}`);
  return (answer as FormGetResult).form;
};

/** Every form and version in both businesses, as one text. */
export const stored = async (): Promise<string> => {
  const [row] = await w.db.admin.execute<{ readonly all: string }>(
    `select coalesce((select string_agg(f::text, '|' order by f.id) from public.enquiry_forms f), '')
         || '#' ||
            coalesce((select string_agg(v::text, '|' order by v.id)
                        from public.enquiry_form_versions v), '') as all`,
  );
  return String(row?.all);
};

/** The answer to `body`, with nothing written beside it. */
export const refusedWhole = async (
  member: Member,
  body: Body,
  business: BusinessId = w.alpha,
): Promise<ReturnType<typeof outcomeOf>> => {
  const before = await stored();
  const answer = outcomeOf(await run(member, body, business));
  expect(await stored()).toBe(before);
  return answer;
};

/** `taken`, or the constraint or words the application's own statement was refused with. */
export const tried = async (statement: string, parameters: readonly unknown[]): Promise<string> => {
  try {
    await w.db.app.withBusiness(w.alpha, async (tx) => await tx.query(statement, parameters));
    return 'taken';
  } catch (error) {
    const { constraint_name: constraint, message } = error as Record<string, unknown>;
    return String(constraint ?? message);
  }
};
