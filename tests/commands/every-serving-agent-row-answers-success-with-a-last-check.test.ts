// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from 'node:fs';
import { parseSync, type TsPropertySignature } from '@swc/core';
import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  AGENT_OPERATIONS,
  type TypedOperation,
} from '../../packages/core-commands/src/commands/agent-operations.ts';
import type { Applied, JudgedLast } from '../../packages/core-commands/src/commands/outcome.ts';

type Serving = Extract<TypedOperation<object>, { readonly serve: unknown }>;
type Answered = Awaited<ReturnType<Serving['serve']>>;

const source = readFileSync('packages/core-commands/src/commands/agent-operations.ts', 'utf8');
const parsed = parseSync(source, { syntax: 'typescript' });
const contract = parsed.body.find(
  (node) =>
    node.type === 'ExportDeclaration' &&
    node.declaration.type === 'TsTypeAliasDeclaration' &&
    node.declaration.id.value === 'TypedOperation',
);
const returns: string[] = [];
const visit = (node: unknown): void => {
  if (node === null || typeof node !== 'object') return;
  if ('type' in node && node.type === 'TsPropertySignature') {
    const property = node as TsPropertySignature;
    if (property.key.type === 'Identifier' && property.key.value === 'serve') {
      const serve = property.typeAnnotation?.typeAnnotation;
      if (serve?.type === 'TsFunctionType') {
        const { start, end } = serve.typeAnnotation.typeAnnotation.span;
        returns.push(
          Buffer.from(source)
            .subarray(start - 1, end - 1)
            .toString(),
        );
      }
    }
  }
  Object.values(node).forEach(visit);
};
visit(contract);

describe('every serving agent row is judged last', () => {
  it('every success requires a final check, including newly added rows', () => {
    expect(returns).toHaveLength(4);
    expect(returns).toEqual(Array.from({ length: 4 }, () => 'Promise<JudgedLast>'));
    expectTypeOf<Answered>().toExtend<Applied | { readonly refusal: unknown }>();
    expectTypeOf<Applied>().not.toExtend<JudgedLast>();
  });

  it('only rows that always refuse authority have no serve', () => {
    for (const [name, operation] of AGENT_OPERATIONS) {
      operation.open((row) => {
        expect('serve' in row, name).toBe(!['business', 'decision'].includes(row.authority));
      });
    }
  });
});
