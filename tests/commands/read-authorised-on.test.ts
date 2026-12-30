// SPDX-License-Identifier: AGPL-3.0-only
//
// A read's `authorisedOn` says what its grant check is asked about, as a
// command's does (`surface.ts`, `CommandDeclaration`). Nothing on the read path
// consumes it: `reads/dispatch.ts` asks at record scope exactly when the
// catalogue row resolves a subject record, and at business scope otherwise.
// The four onboarding reads check their target's client scope inside their handler. So
// the declaration is held to the catalogue here, or it could say anything
// (THERMO-RECHECK-2 H3: `task.read` was declared `business`).

import { describe, expect, it } from 'vitest';
import { COMMAND_SURFACE } from '../../packages/core-wire/src/surface.ts';
import { READ_CATALOGUE } from '../../packages/core-commands/src/reads/catalogue.ts';

const TARGET_READS = [
  'questionnaire.get',
  'reference.list',
  'reference.sign_read',
  'voice_pack.get',
];

describe("a read's declared authority scope", () => {
  const reads = COMMAND_SURFACE.filter((row) => row.kind === 'read');

  it('is the scope the read path checks at', () => {
    const declared = Object.fromEntries(reads.map((row) => [row.name, row.authorisedOn]));
    const checked = Object.fromEntries(
      Object.entries(READ_CATALOGUE).map(([name, row]) => [
        name,
        // `self`: no grant is asked; the answer is the caller's own (C23) or
        // serves the caller's own rows only (the inbox).
        TARGET_READS.includes(name)
          ? 'target'
          : row.authority === 'self'
            ? 'self'
            : 'subject' in row
              ? 'record'
              : 'business',
      ]),
    );
    expect(declared).toStrictEqual(checked);
  });

  it('declares target scope only for the four reads that check the requested client', () => {
    expect(
      reads
        .filter((row) => row.authorisedOn === 'target')
        .map((row) => row.name)
        .toSorted(),
    ).toEqual(TARGET_READS);
    for (const name of TARGET_READS) {
      const row = READ_CATALOGUE[name as keyof typeof READ_CATALOGUE];
      expect(row.authority).toBe('holds-any-grant');
      expect(row.identifiers).toHaveLength(1);
    }
  });

  it('is record scope for task.read, task.execution, task.mentionable, task.receipt, trace.read and the two map reads alone', () => {
    const record = reads.filter((row) => row.authorisedOn === 'record').map((row) => row.name);
    expect(record.toSorted()).toStrictEqual([
      'map.frontier',
      'map.view',
      'task.execution',
      'task.mentionable',
      'task.read',
      'task.receipt',
      'trace.read',
    ]);
  });
});
