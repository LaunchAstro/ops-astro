// SPDX-License-Identifier: AGPL-3.0-only
// A new grant subject must not outlive the grant that admitted its topic.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parseSync, printSync } from '@swc/core';
import { describe, expect, it } from 'vitest';

const paths = {
  subjectsOf: 'packages/core-records/src/authority/grants.ts',
  recipientSubjects: 'packages/core-records/src/inbox/access.ts',
  heldBy: 'packages/core-records/src/inbox/access.ts',
  earliestExpiry: 'packages/core-commands/src/reads/live-realtime.ts',
} as const;
type Selector = keyof typeof paths;

function declaration(name: Selector): string {
  const source = parseSync(readFileSync(paths[name], 'utf8'), { syntax: 'typescript' });
  const found = source.body.find((statement) => {
    const node = statement.type === 'ExportDeclaration' ? statement.declaration : statement;
    return (
      (node.type === 'FunctionDeclaration' && node.identifier.value === name) ||
      (node.type === 'VariableDeclaration' &&
        node.declarations.some((one) => one.id.type === 'Identifier' && one.id.value === name))
    );
  });
  if (found === undefined) throw new Error(`Missing admission selector: ${name}`);
  return printSync({ ...source, body: [found] }, { minify: true }).code;
}

function subjectKinds(text: string): readonly string[] {
  return [...text.matchAll(/(?:\bkind\s*:|\bsubject_kind\s*=)\s*['"]([^'"]+)['"]/gu)].map(
    (match) => match[1]!,
  );
}

function uncovered(admissions: readonly string[], expiry: string): readonly string[] {
  const covered = new Set(subjectKinds(expiry));
  return [...new Set(admissions.flatMap((text) => subjectKinds(text)))].filter(
    (kind) => !covered.has(kind),
  );
}

const names = ['subjectsOf', 'recipientSubjects', 'heldBy'] as const;
// These pins make an indirect helper or a different SQL subject walk demand a
// review of expiry coverage too. Updating a pin alone does not extend coverage.
const pins: Readonly<Record<(typeof names)[number], string>> = {
  subjectsOf: 'cdf6c9f6422fe63c87d779c35dde7a009ff2a5a57fb453481b65009af480de22',
  recipientSubjects: '3ee006c32675abb4194d3e7d1fcd311453aa627b4dd2b5fa55f976c4e43e5f3f',
  heldBy: 'cc7a9b5a10cda1877d07a35bea59ba75aa0983fffd090d9337c68d3a67929553',
};

describe('live token expiry covers every admitted grant subject', () => {
  it('covers the session, board and conversation selectors', () => {
    const admissions = names.map((name) => declaration(name));
    expect([...new Set(admissions.flatMap((text) => subjectKinds(text)))].toSorted()).toEqual([
      'actor',
      'person',
    ]);
    expect(uncovered(admissions, declaration('earliestExpiry'))).toEqual([]);
  });

  it.each(names)('requires an expiry review when %s changes its subject walk', (name) => {
    expect(createHash('sha256').update(declaration(name)).digest('hex')).toBe(pins[name]);
  });

  it.each(names)(
    'rejects a mutation admitting groups through %s without capping their expiry',
    (name) => {
      const admissions = names.map((selector) => {
        const original = declaration(selector);
        return selector === name
          ? original.replaceAll("'actor'", "'group'").replaceAll('"actor"', '"group"')
          : original;
      });
      expect(uncovered(admissions, declaration('earliestExpiry'))).toEqual(['group']);
    },
  );
});
