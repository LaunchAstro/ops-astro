// SPDX-License-Identifier: AGPL-3.0-only
import { createHash } from 'node:crypto';

// These reviewed migrations name realtime.send only in catalogue signatures:
// the caller-security check, emitter capability check and exact census exception.
const signatures = [
  {
    name: '20261221045329_live_receiver_role.sql',
    sha256: '05fdf879082dd32401ee9aead5f3a342029e8ec48abb8f5cc0645e977d6a2401',
    signature: 'realtime . send ( jsonb , text , text , boolean )',
    references: 3,
  },
  {
    name: '20261221045330_api_roles_outside_public_policies_live_receiver_check.sql',
    sha256: '69c987ee368fb4c4c0ed39e5a3888856ed692fd6ab9344a24ed67640253567b2',
    signature: 'realtime . send ( jsonb , text , text , boolean )',
    references: 1,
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
