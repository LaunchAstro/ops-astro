// SPDX-License-Identifier: AGPL-3.0-only
//
// S0-5: the gate's decision, on its own, with two seeded stand-ins (one
// invitation, one client-data) so the invitation leg is proved before any
// real invitation command exists. The same decision is what the command
// envelope asks (`s0-5-readiness.test.ts` drives it through the real API).

import { describe, expect, it } from 'vitest';
import { COMMAND_EFFECTS, type DataEffects } from '../../packages/core-wire/src/index.ts';
import { GATE_ITEMS, gateDecision } from '../../packages/core-commands/src/index.ts';
import type { Readiness } from '../../packages/core-commands/src/commands/first-client-gate.ts';

const NONE: DataEffects = { writes: [], intake: [], outside: [], access: false };
const INVITATION_STAND_IN: DataEffects = { ...NONE, access: true };
const CLIENT_DATA_STAND_IN: DataEffects = {
  ...NONE,
  writes: [{ kind: 'records', scope: 'client' }],
};
const MADE_UP_SAFE: DataEffects = {
  ...NONE,
  writes: [{ kind: 'business_settings', scope: 'business' }],
};

/** An installation as the gate reads it; without the test mark unless one is given. */
const at = (mode: string, open: readonly string[], test_only = false): Readiness => ({
  mode,
  open_items: [...open],
  test_only,
});

describe('S0-5 gate refusals (the decision, seeded stand-ins)', () => {
  it('S0-5 gate refusals: each stand-in is shut by each open item on a real-data installation, and runs once every item is done', () => {
    for (const effects of [INVITATION_STAND_IN, CLIENT_DATA_STAND_IN]) {
      for (const item of GATE_ITEMS) {
        expect(gateDecision(effects, at('real', [item]))).toStrictEqual([item]);
      }
      expect(gateDecision(effects, at('real', []))).toStrictEqual([]);
    }
  });

  it('S0-5 gate refusals: a made-up-safe command is never shut', () => {
    expect(gateDecision(MADE_UP_SAFE, at('real', GATE_ITEMS))).toStrictEqual([]);
    expect(gateDecision(MADE_UP_SAFE, at('made-up', GATE_ITEMS))).toStrictEqual([]);
  });

  it('S0-5 gate refusals: fail closed: no installation row, or a mode it does not know, shuts every gated command', () => {
    for (const effects of [INVITATION_STAND_IN, CLIENT_DATA_STAND_IN]) {
      expect(gateDecision(effects, null)).toStrictEqual(['installation']);
      expect(gateDecision(effects, at('staging', [], true))).toStrictEqual(['installation']);
    }
  });

  it('S0-5 gate refusals: a made-up installation without the test mark is shut, naming its open items, or the installation once none is open', () => {
    for (const effects of [INVITATION_STAND_IN, CLIENT_DATA_STAND_IN]) {
      expect(gateDecision(effects, at('made-up', GATE_ITEMS))).toStrictEqual([...GATE_ITEMS]);
      expect(gateDecision(effects, at('made-up', []))).toStrictEqual(['installation']);
    }
  });

  it('S0-5 gate refusals: the test mark lets a made-up installation run, and opens nothing on a real-data one', () => {
    for (const effects of [INVITATION_STAND_IN, CLIENT_DATA_STAND_IN]) {
      expect(gateDecision(effects, at('made-up', GATE_ITEMS, true))).toStrictEqual([]);
      expect(gateDecision(effects, at('real', ['security-pass'], true))).toStrictEqual([
        'security-pass',
      ]);
    }
  });
});

describe('client tag management follows first-client readiness', () => {
  it.each(['client_tag.rename', 'client_tag.delete'] as const)(
    '%s waits for readiness on a real-data installation',
    (name) => {
      const effects = COMMAND_EFFECTS[name];
      expect(gateDecision(effects, at('real', ['security-pass']))).toStrictEqual(['security-pass']);
      expect(gateDecision(effects, at('real', []))).toStrictEqual([]);
      expect(gateDecision(effects, at('made-up', ['security-pass'], true))).toStrictEqual([]);
    },
  );
});
