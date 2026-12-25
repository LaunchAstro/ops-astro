// SPDX-License-Identifier: AGPL-3.0-only
import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import * as credentialKeys from '../../packages/core-records/src/authority/credential-keys.ts';
import * as records from '../../packages/core-records/src/index.ts';

const ring = (id: string): string => `${id}:${randomBytes(32).toString('base64url')}`;
const event = ['business', 'actor', 'task.create', 'a'.repeat(64)] as const;

describe('the keyring uses the records package offers', () => {
  it('offers neither the handed keyring nor its parser', () => {
    expect(records).not.toHaveProperty('handedCredentialKeys');
    expect(records).not.toHaveProperty('parseCredentialKeys');
  });

  it('answers the audit fingerprint the handed keyring makes, and nothing without one', () => {
    const keys = ring('a');
    const held = credentialKeys.parseCredentialKeys('a', keys);
    if (!held.ok) throw new Error(held.problem);
    const under = records.runnerUnderKeys('a', keys);
    expect(under?.(() => records.handedAuditMac(...event))).toBe(held.keys.auditMac(...event));
    expect(records.handedAuditMac(...event)).toBeUndefined();
  });

  it.each([
    [undefined, ring('a')],
    ['a', undefined],
    ['a', ''],
    ['b', ring('a')],
    ['a', 'a:short'],
  ])('gives no runner for settings that name no usable keyring (%#)', (active, keys) => {
    expect(records.runnerUnderKeys(active, keys)).toBeUndefined();
  });
});
