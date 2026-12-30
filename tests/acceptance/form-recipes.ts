// SPDX-License-Identifier: AGPL-3.0-only
//
// The matrix's bodies for the forms made in the app (#4204): the admin makes a form first, and
// saves, publishes or closes it where the command needs that; and a form of another business's.

import { randomUUID } from 'node:crypto';
import type { CommandName } from '../../packages/core-wire/src/surface.ts';

type Body = Readonly<Record<string, unknown>>;
interface FormContext {
  asPerson(
    name: CommandName,
    body: Body,
  ): Promise<{ readonly code: string; readonly body: Record<string, unknown> }>;
}

/** A draft that lacks nothing. Every name and address is made up. */
export const WHOLE_FORM = {
  extras: { phone: 'optional', business: 'off', interest: 'off' },
  questions: [
    {
      key: 'team_size',
      label: 'How many people work there?',
      kind: 'choice',
      required: true,
      private: true,
      choices: ['1 to 4', '5 to 19'],
    },
  ],
  notice: {
    collector: 'Made Up Studio collects your details.',
    purpose: 'To answer your message.',
    sharedWith: 'Nobody else.',
    overseas: 'They stay in Australia.',
    access: 'Write to us to see or correct them.',
    policyUrl: 'https://studio.example/privacy',
  },
  websites: ['https://studio.example'],
  contact: 'hello@example.com',
  thanks: 'Thank you.',
} as const;

const FROM_A_FORM: ReadonlySet<string> = new Set([
  'form.save_draft',
  'form.publish',
  'form.close',
  'form.reopen',
  'form.get',
]);

/** The admin's body for one form command, or undefined for any other name. */
export async function formBody(
  name: CommandName,
  context: FormContext,
): Promise<{ readonly body: Record<string, unknown> } | undefined> {
  if (name === 'form.create') return { body: { name: 'A form' } };
  if (name === 'form.list') return { body: {} };
  if (!FROM_A_FORM.has(name)) return undefined;
  const done = async (command: CommandName, body: Body): Promise<Record<string, unknown>> => {
    const answer = await context.asPerson(command, body);
    if (answer.code !== 'ok') throw new Error(`matrix: ${command} refused ${answer.code}`);
    return answer.body['detail'] as Record<string, unknown>;
  };
  const { formId } = await done('form.create', { name: 'A form' });
  if (name === 'form.get') return { body: { formId } };
  const save = { formId, expectedRevision: 1, name: 'A form', draft: WHOLE_FORM };
  if (name === 'form.save_draft') return { body: save };
  await done('form.save_draft', save);
  const publish = { formId, expectedRevision: 2 };
  if (name === 'form.publish') return { body: publish };
  await done('form.publish', publish);
  if (name === 'form.reopen') await done('form.close', { formId });
  return { body: { formId } };
}

/** Each form command that names a form, with a body that is right but for the form. */
export const FORM_CELLS: readonly (readonly [CommandName, (formId: string) => Body])[] = [
  [
    'form.save_draft',
    (formId) => ({ formId, expectedRevision: 1, name: 'Not mine', draft: WHOLE_FORM }),
  ],
  ['form.publish', (formId) => ({ formId, expectedRevision: 1 })],
  ['form.close', (formId) => ({ formId })],
  ['form.reopen', (formId) => ({ formId })],
  ['form.get', (formId) => ({ formId })],
];

/** A form of another business's, for the identifier cases. */
export async function seedForeignForm(
  admin: { execute(sql: string, values: readonly unknown[]): Promise<unknown> },
  business: string,
  by: { readonly actorId: string | null },
): Promise<string> {
  const id = randomUUID();
  await admin.execute(
    `insert into public.enquiry_forms
       (business_id, id, form_key, name, content, created_by_actor_id, updated_by_actor_id)
     values ($1, $2, $3, 'Foreign', $4::text::jsonb, $5, $5)`,
    [business, id, `embed-foreign-${id.slice(0, 8)}`, JSON.stringify(WHOLE_FORM), by.actorId],
  );
  return id;
}
