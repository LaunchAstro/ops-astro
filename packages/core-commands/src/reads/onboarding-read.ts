// SPDX-License-Identifier: AGPL-3.0-only
//
// `onboarding.read` (#4199): one client's onboarding and its steps, spread into `READ_CATALOGUE`
// through `client-reads.ts`. Its steps are tasks, so it asks what `task.todos` asks for a client
// and nothing of its own: `task:read` over the business at the door, then `admitTodoScope`. A
// caller that check turns away gets the same answer here.

import { isUuid, readOnboarding } from '../../../core-records/src/index.ts';
import { invalid } from '../commands/operands.ts';
import type { ReadRow } from './read-row.ts';
import { admitTodoScope } from './todo-admission.ts';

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
      const read = await readOnboarding(tx, clientId);
      return { ok: true, clientId, ...read };
    },
  },
};
