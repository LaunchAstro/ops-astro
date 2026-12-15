// SPDX-License-Identifier: AGPL-3.0-only
import { createHash } from 'node:crypto';

// These reviewed migrations name realtime.send only in catalogue signatures:
// the caller-security check, emitter capability check and exact census exception.
const signatures = [
  {
    name: '20261214225702_live_receiver_role.sql',
    sha256: '1bceee7908fcde4b06a3d887d63e3aed6fb4843c823fcfdacaa72044a4dee77c',
    signature: 'realtime . send ( jsonb , text , text , boolean )',
    references: 3,
  },
  {
    name: '20261214231151_api_roles_outside_public_policies_live_receiver_check.sql',
    sha256: '616960d28cf0651dcb9f97f40df009d788dcd025604224641091105e6f2bf373',
    signature: 'realtime . send ( jsonb , text , text , boolean )',
    references: 2,
  },
] as const;

/** Match exact reviewed bytes and each migration's non-call signature references. */
export function reviewedSignatureReferences(
  name: string,
  sql: string,
  expressions: readonly string[],
): boolean {
  return signatures.some(
    (receiver) =>
      name === receiver.name &&
      createHash('sha256').update(sql).digest('hex') === receiver.sha256 &&
      expressions.length === receiver.references &&
      expressions.every((expression) => expression === receiver.signature),
  );
}
