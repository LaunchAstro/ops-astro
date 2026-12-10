// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from 'node:fs';
import { parseSync, type CallExpression, type Expression, type TsType } from '@swc/core';
import { Visitor } from '@swc/core/Visitor.js';
import { expect, it } from 'vitest';
import { MIGRATION_SUITES } from '../support/migration-suite-files.ts';

class DatabaseFactories extends Visitor {
  readonly calls: CallExpression[] = [];
  override visitTsType(node: TsType): TsType {
    return node;
  }
  override visitCallExpression(node: CallExpression): Expression {
    if (
      node.callee.type === 'Identifier' &&
      ['createEmptyDatabase', 'createFreshDatabase'].includes(node.callee.value)
    )
      this.calls.push(node);
    return super.visitCallExpression(node);
  }
}

it.each(MIGRATION_SUITES)('%s obtains its server from the private migration fixture', (file) => {
  const source = readFileSync(file, 'utf8');
  expect(
    /const serverUrl = migrationTestServer\(\);/u.test(source),
    'uses the provided server',
  ).toBe(true);
  expect(
    source.includes('const databaseOptions = serverUrl === undefined ? {} : { serverUrl };'),
  ).toBe(true);
  const visitor = new DatabaseFactories();
  visitor.visitProgram(parseSync(source, { syntax: 'typescript' }));
  expect(visitor.calls.length).toBeGreaterThan(0);
  for (const call of visitor.calls) {
    const options = call.arguments[0]?.expression;
    expect(
      options?.type === 'ObjectExpression' &&
        options.properties.some(
          (property) =>
            property.type === 'SpreadElement' &&
            property.arguments.type === 'Identifier' &&
            property.arguments.value === 'databaseOptions',
        ),
      'every database factory receives the provided server',
    ).toBe(true);
  }
});
