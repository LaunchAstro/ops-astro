// SPDX-License-Identifier: AGPL-3.0-only
import {
  isUuid,
  type Scope,
  type Session,
  type TenantQuery,
} from '../../../core-records/src/index.ts';
import type { UncheckedRequest } from './requests.ts';

type Lookup = readonly [string, (tx: TenantQuery, id: string) => Promise<Scope | undefined>];

export const REFERENCE_TARGET_LOOKUPS: Readonly<Record<'reference.upload_start', Lookup>> = {
  'reference.upload_start': [
    'clientId',
    (_tx, id) => Promise.resolve({ kind: 'party', id: id.toLowerCase() }),
  ],
};

export async function referenceScope(
  tx: TenantQuery,
  session: Session,
  request: UncheckedRequest,
): Promise<Scope | undefined> {
  if (
    !['reference.upload_parts', 'reference.upload_complete', 'reference.annotate'].includes(
      request.command,
    )
  )
    return undefined;
  const id = request['referenceId'];
  if (!isUuid(id)) return { kind: 'business', id: null };
  const [owned] = await tx.query<Scope>(
    `select 'party' as kind, client_id as id from public.client_references
      where business_id = $1 and id = $2 and uploaded_by_person_id = $3`,
    [tx.businessId, id, session.personId],
  );
  return owned ?? { kind: 'business', id: null };
}
