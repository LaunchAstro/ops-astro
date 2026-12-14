// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import { COMMAND_SURFACE, EXTERNAL_WRITES } from '../../packages/core-wire/src/surface.ts';

describe('a client AI choice has one person-only command', () => {
  it('admits the external write only at the client and never as an agent operation', () => {
    expect(EXTERNAL_WRITES).toContain('client.set_ai_permission');
    expect(
      COMMAND_SURFACE.find(({ name }) => String(name) === 'client.set_ai_permission'),
    ).toMatchObject({
      kind: 'write',
      collection: 'questionnaire',
      action: 'write',
      authorisedOn: 'target',
      untargetedIdentifiers: ['clientId'],
      agent: 'never',
      audited: true,
      operands: { clientId: 'id', enabled: 'flag' },
    });
  });

  it('offers no provider or requester operand on the client command', () => {
    const declaration = COMMAND_SURFACE.find(
      ({ name }) => String(name) === 'client.set_ai_permission',
    );
    expect(declaration).toBeDefined();
    expect(Object.keys(declaration?.operands ?? {})).toEqual(['clientId', 'enabled']);
  });
});
