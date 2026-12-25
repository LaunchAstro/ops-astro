// SPDX-License-Identifier: AGPL-3.0-only
import { createHash } from 'node:crypto';

// These reviewed migrations name realtime.send only in catalogue signatures:
// the caller-security check, emitter capability check and exact census exception.
const signatures = [
  {
    name: '20261221045329_live_receiver_role.sql',
    sha256: '279ea01a296b4bfffeaca29ab88ee20a8ccbb0b1dc61bc050dd551a88f390a45',
    signature: 'realtime . send ( jsonb , text , text , boolean )',
    references: 3,
  },
  {
    name: '20261221045330_api_roles_outside_public_policies_live_receiver_check.sql',
    sha256: 'df0272791b1dd03d31d109becfe9255366e7ef2edc18cfd6f2eebff0642da1d2',
    signature: 'realtime . send ( jsonb , text , text , boolean )',
    references: 1,
  },
  {
    name: '20261225074500_api_roles_storage_routines_live_receiver_check.sql',
    sha256: '873e9a00f98090f7d895e32da0f97a986f4c9fbe8ad390c2b70a37f77e864c82',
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
