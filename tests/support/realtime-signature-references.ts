// SPDX-License-Identifier: AGPL-3.0-only
import { createHash } from 'node:crypto';

// This reviewed migration names realtime.send only in privilege signatures:
// four catalogue arguments, two GRANT statements and one REVOKE statement.
const receiver = {
  name: '20261214225702_live_receiver_role.sql',
  sha256: 'd4a87d0675e808f7beafb6a7d44da28806bd0f7ec2ef76dcc614e0403ffa13dc',
  signature: 'realtime . send ( jsonb , text , text , boolean )',
  references: 7,
} as const;

/** Match the exact reviewed bytes and all seven non-call signature references. */
export function reviewedSignatureReferences(
  name: string,
  sql: string,
  expressions: readonly string[],
): boolean {
  return (
    name === receiver.name &&
    createHash('sha256').update(sql).digest('hex') === receiver.sha256 &&
    expressions.length === receiver.references &&
    expressions.every((expression) => expression === receiver.signature)
  );
}
