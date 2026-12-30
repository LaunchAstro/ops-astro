// SPDX-License-Identifier: AGPL-3.0-only
//
// Forms made in the app and shown on a website (#4151, #4204): made, their draft changed,
// published, closed and opened again.
//
// The envelope has asked `settings:manage` of the whole business and refused every agent. Each
// change holds that grant to commit, then the form's row, and asks the grant again, so one
// revoked during the wait writes nothing. Another business's form answers as a made-up id does.
//
// A save and a publish name the revision they read: the later of two people is told, and nothing
// is overwritten or published unseen. Closing names none, so that a form is shut whatever
// somebody else is doing to its draft. Publishing is one act by one person here; an approval
// apart from it comes with #3589, and would stand in `publishDraft`.

import {
  holdForm,
  insertForm,
  isUuid,
  publishForm,
  saveFormDraft,
  setFormState,
  type FormRow,
  type TenantQuery,
} from '../../../core-records/src/index.ts';
import { askAutomationAuthority, holdAutomationAuthority } from './automation-authority.ts';
import type { CommandContext } from './context.ts';
import { missingToPublish, NEW_FORM, readDraft, readFormName } from './enquiry-form-shape.ts';
import type { Handler } from './handler-types.ts';
import { applied, isRefused, refused, type HandlerOutcome, type Refused } from './outcome.ts';
import { refuseCommand, refuseNotFound } from './refusal.ts';

const NAME_FIX = 'Send name as text of 1 to 120 characters, on one line.';
const REVISION_FIX = 'Send expectedRevision as the whole number form.get showed.';

const invalid = (names: readonly string[], fixes: readonly string[]): HandlerOutcome =>
  refused(refuseCommand('FIELD_VALUE_INVALID', names, fixes));
const notPermitted = (names: readonly string[], fix: string): HandlerOutcome =>
  refused(refuseCommand('TRANSITION_NOT_PERMITTED', names, [fix]));

const isRevision = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;

/** The applied answer, its audit event naming the form. */
const changed = (
  form: Pick<FormRow, 'id'>,
  revision: number,
  detail: Readonly<Record<string, unknown>>,
): HandlerOutcome => ({
  ...applied(null, revision, { formId: form.id, ...detail }),
  auditSubjectId: form.id,
});

export const makeForm: Handler<'form.create'> = async (tx, context, request) => {
  const name = readFormName(request.name);
  if (name === undefined) return invalid(['name'], [NAME_FIX]);
  const lost = await holdAutomationAuthority(tx, context);
  if (lost !== null) return lost;
  const { actorId } = context.session;
  const form = await insertForm(tx, { name, content: NEW_FORM, actorId });
  return changed(form, form.revision, { key: form.key });
};

/** The named form held to commit under a grant that still stands, or the refusal. */
async function held(
  tx: TenantQuery,
  context: CommandContext,
  formId: unknown,
): Promise<FormRow | Refused> {
  if (!isUuid(formId)) return refused(refuseNotFound(['formId']));
  const before = await holdAutomationAuthority(tx, context);
  if (before !== null && isRefused(before)) return before;
  const form = await holdForm(tx, formId);
  if (form === undefined) return refused(refuseNotFound(['formId']));
  const after = await askAutomationAuthority(tx, context);
  return after !== null && isRefused(after) ? after : form;
}

const stale = (form: FormRow): HandlerOutcome =>
  refused(
    refuseCommand(
      'VERSION_STALE',
      [`revision=${form.revision}`],
      ['Somebody changed this form meanwhile. Read it again and make your change on that.'],
    ),
  );

export const saveDraft: Handler<'form.save_draft'> = async (tx, context, request) => {
  const { expectedRevision } = request;
  if (!isRevision(expectedRevision)) return invalid(['expectedRevision'], [REVISION_FIX]);
  const name = readFormName(request.name);
  if (name === undefined) return invalid(['name'], [NAME_FIX]);
  const draft = readDraft(request.draft);
  if (!draft.ok) return invalid(draft.fields, draft.fixes);
  const form = await held(tx, context, request.formId);
  if ('refusal' in form) return form;
  if (form.revision !== expectedRevision) return stale(form);
  const { actorId } = context.session;
  const revision = await saveFormDraft(tx, form.id, { name, content: draft.content, actorId });
  return changed(form, revision, { missing: missingToPublish(draft.content) });
};

export const publishDraft: Handler<'form.publish'> = async (tx, context, request) => {
  const { expectedRevision } = request;
  if (!isRevision(expectedRevision)) return invalid(['expectedRevision'], [REVISION_FIX]);
  const form = await held(tx, context, request.formId);
  if ('refusal' in form) return form;
  if (form.revision !== expectedRevision) return stale(form);
  if (form.publishedRevision === form.revision) {
    return form.state === 'closed'
      ? notPermitted(['state=closed'], 'This draft is published already. Open the form again.')
      : notPermitted(['state=published'], 'This draft is published already.');
  }
  const missing = missingToPublish(form.content);
  if (missing.length > 0) {
    return notPermitted(
      missing,
      'Fill in each field named: a form needs a whole privacy notice, another contact, words of thanks and at least one website.',
    );
  }
  const version = await publishForm(tx, form.id, context.session.actorId);
  return changed(form, form.revision, { ...version });
};

/** Close a published form, or open a closed one; any other state is refused by name. */
const turn =
  (from: 'published' | 'closed', to: 'published' | 'closed', fix: string) =>
  async (
    tx: TenantQuery,
    context: CommandContext,
    request: { readonly formId: string },
  ): Promise<HandlerOutcome> => {
    const form = await held(tx, context, request.formId);
    if ('refusal' in form) return form;
    if (form.state !== from) return notPermitted([`state=${form.state}`], fix);
    await setFormState(tx, form.id, to, context.session.actorId);
    return changed(form, form.revision, { state: to });
  };

export const closeForm: Handler<'form.close'> = turn(
  'published',
  'closed',
  'Only a published form can be closed.',
);
export const reopenForm: Handler<'form.reopen'> = turn(
  'closed',
  'published',
  'Only a closed form can be opened again.',
);
