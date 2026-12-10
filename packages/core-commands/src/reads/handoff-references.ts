// SPDX-License-Identifier: AGPL-3.0-only
import type { Session, TenantQuery } from '../../../core-records/src/index.ts';
import type { HandoffReference } from '../../../core-wire/src/index.ts';
import { refuseCommand, type CommandRefusal } from '../commands/refusal.ts';

// The signed-reader implementation must use this transaction and the held client lock.
// It returns only ready files with attachment downloads, never pending uploads or object keys.
export type HandoffReferencesReader = (
  tx: TenantQuery,
  session: Session,
  clientId: string,
) => Promise<readonly HandoffReference[] | CommandRefusal>;

export const readHandoffReferences: HandoffReferencesReader = () =>
  Promise.resolve(
    refuseCommand(
      'REFERENCE_READ_UNAVAILABLE',
      [],
      ['References downloads are not available for handoff yet.'],
    ),
  );
