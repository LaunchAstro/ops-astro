// SPDX-License-Identifier: AGPL-3.0-only

import {
  checkAuthority,
  clientsReached,
  isClientPermissionOwner,
  isUuid,
  lockAccess,
  readClientAiPermission,
  subjectsOf,
} from '../../../core-records/src/index.ts';
import type { ClientAiPermissionResult } from '../../../core-wire/src/index.ts';
import { invalid } from '../commands/operands.ts';
import { refuseNotFound } from '../commands/refusal.ts';
import type { ReadRow } from './read-row.ts';
import { isInternalReader } from './tasks.ts';

export interface ClientAiPermissionOperands {
  readonly 'client.ai_permission': { readonly clientId: string };
}

export type { ClientAiPermissionResult };

export const CLIENT_AI_PERMISSION_READS: {
  readonly 'client.ai_permission': ReadRow<'client.ai_permission'>;
} = {
  'client.ai_permission': {
    identifiers: ['clientId'],
    parse: ({ clientId }) =>
      isUuid(clientId)
        ? { ok: true, operands: { clientId: clientId.toLowerCase() } }
        : { ok: false, refusal: invalid('clientId', 'Name your client by its identifier.') },
    spine: false,
    authority: 'holds-any-grant',
    outsiderNotFound: true,
    disclosed: (answer) => ('permission' in answer ? answer.permission.clientId : undefined),
    async serve(tx, session, { clientId }) {
      if (session.credentialScope !== undefined) return refuseNotFound();
      await lockAccess(tx, 'shared');
      const subjects = subjectsOf(session);
      const internal = isInternalReader(session.roleKey);
      if (internal) {
        const reached = await clientsReached(tx, subjects, [clientId]);
        if (reached === null || reached.length === 0) return refuseNotFound();
      } else {
        const read = await checkAuthority(tx, subjects, {
          collection: 'questionnaire',
          action: 'read',
          scope: { kind: 'party', id: clientId },
        });
        if (!read.ok || !(await isClientPermissionOwner(tx, session, clientId)))
          return refuseNotFound();
      }
      const permission = await readClientAiPermission(tx, clientId, internal);
      if (permission === undefined) return refuseNotFound();
      const write =
        !internal &&
        (
          await checkAuthority(tx, subjects, {
            collection: 'questionnaire',
            action: 'write',
            scope: { kind: 'party', id: clientId },
          })
        ).ok;
      return { ok: true, permission: { ...permission, canChange: write } };
    },
  },
};
