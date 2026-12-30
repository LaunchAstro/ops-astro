// SPDX-License-Identifier: AGPL-3.0-only
//
// `onboarding.read` (#4199): one client's onboarding and its steps, spread into `READ_CATALOGUE`
// through `client-reads.ts`. Its steps are tasks, so it asks what `task.todos` asks for a client
// and nothing of its own: `task:read` over the business at the door, then `admitTodoScope`. A
// caller that check turns away gets the same answer here.
//
// `templates` is what this caller may start one from (#4236): none for a client that has an
// onboarding or is archived, and none for a caller without the two keys `onboarding.start` asks.
// `mayRecord` is whether they hold what `onboarding.step_result` asks at this client (#4238), and
// `mayRestart` the same for `onboarding.restart` once it has stopped (#4239).
// All three only save a press that would be refused; each command asks for its keys itself.

import {
  checkAuthority,
  isUuid,
  offeredTemplates,
  readOnboarding,
  subjectsOf,
  type Session,
  type TenantQuery,
} from '../../../core-records/src/index.ts';
import { invalid } from '../commands/operands.ts';
import type { ReadRow } from './read-row.ts';
import { admitTodoScope } from './todo-admission.ts';

/** Whether this caller holds what `onboarding.start` asks for: both keys, across the business. */
async function mayStart(tx: TenantQuery, session: Session): Promise<boolean> {
  const scope = { kind: 'business', id: null } as const;
  const subjects = subjectsOf(session);
  const record = await checkAuthority(tx, subjects, {
    collection: 'record',
    action: 'write',
    scope,
  });
  if (!record.ok) return false;
  return (await checkAuthority(tx, subjects, { collection: 'task', action: 'write', scope })).ok;
}

/** Whether this caller holds what a step's result and a restart ask: `task:write` at the client. */
const mayRecordAt = async (tx: TenantQuery, session: Session, clientId: string): Promise<boolean> =>
  (
    await checkAuthority(tx, subjectsOf(session), {
      collection: 'task',
      action: 'write',
      scope: { kind: 'party', id: clientId },
    })
  ).ok;

export const ONBOARDING_READS: { readonly 'onboarding.read': ReadRow<'onboarding.read'> } = {
  'onboarding.read': {
    identifiers: ['clientId'],
    parse: ({ clientId }) =>
      isUuid(clientId)
        ? { ok: true, operands: { clientId: clientId.toLowerCase() } }
        : {
            ok: false,
            refusal: invalid('clientId', 'Send clientId as a client’s id from client.list.'),
          },
    spine: false,
    authority: 'declared',
    outsiderNotFound: false,
    disclosed: (answer) => ('onboarding' in answer ? answer.clientId : undefined),
    async serve(tx, session, { clientId }) {
      const admitted = await admitTodoScope(tx, session, { client: clientId });
      if ('refusal' in admitted) return admitted.refusal;
      const { clientName, archived, onboarding } = await readOnboarding(tx, clientId);
      const startable = onboarding === null && !archived && (await mayStart(tx, session));
      const templates = startable ? offeredTemplates() : [];
      const state = onboarding?.state;
      const open = state === 'running' || state === 'stopped';
      const writes = open && (await mayRecordAt(tx, session, clientId));
      const mayRecord = writes && state === 'running';
      const mayRestart = writes && state === 'stopped';
      return { ok: true, clientId, clientName, onboarding, templates, mayRecord, mayRestart };
    },
  },
};
