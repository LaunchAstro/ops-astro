// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { nonPrivateRealtimeSends } from '../support/private-realtime-sends.ts';
import { reviewed } from '../support/realtime-store-reads.ts';
import { reviewedSignatureReferences } from '../support/realtime-signature-references.ts';

const call = (argument: string) => `realtime.send('{}', 'event', 'topic'${argument})`;

/** Prove the reviewed signature exception cannot admit changed SQL or real calls. */
export function receiverSignatureCases(migrations: URL): void {
  it('accepts only the three reviewed receiver privilege signatures', () => {
    const name = '20261214225702_live_receiver_role.sql';
    const sql = readFileSync(new URL(name, migrations), 'utf8');
    const expressions = nonPrivateRealtimeSends(sql, reviewed(name, sql));
    expect(expressions).toHaveLength(3);
    expect(reviewedSignatureReferences(name, sql, expressions)).toBe(true);
    expect(reviewedSignatureReferences(`unreviewed-${name}`, sql, expressions)).toBe(false);
    expect(reviewedSignatureReferences(name, sql, expressions.slice(1))).toBe(false);
    expect(reviewedSignatureReferences(name, sql, [...expressions, call(', false')])).toBe(false);
    expect(reviewedSignatureReferences(name, sql, [call(', false'), ...expressions.slice(1)])).toBe(
      false,
    );
  });

  it.each([
    ['a modified receiver copy', '\n-- changed byte'],
    ['a real send added to the receiver', `\nselect ${call(', false')};`],
  ])('refuses %s', (_, suffix) => {
    const name = '20261214225702_live_receiver_role.sql';
    const original = readFileSync(new URL(name, migrations), 'utf8');
    const sql = original + suffix;
    // Changed bytes lose the setting-read exception before signatures are considered.
    expect(() => nonPrivateRealtimeSends(sql, reviewed(name, sql))).toThrow(/setting storage/u);
    const expressions = nonPrivateRealtimeSends(sql, true);
    expect(expressions.length).toBeGreaterThan(0);
    expect(reviewedSignatureReferences(name, sql, expressions)).toBe(false);
  });

  it('refuses a real send under the receiver file name', () => {
    const name = '20261214225702_live_receiver_role.sql';
    const sql = `select ${call(', false')};`;
    expect(nonPrivateRealtimeSends(sql)).toHaveLength(1);
    expect(reviewedSignatureReferences(name, sql, nonPrivateRealtimeSends(sql))).toBe(false);
  });
}
