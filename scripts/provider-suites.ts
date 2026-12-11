// SPDX-License-Identifier: AGPL-3.0-only
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseSync, type ExprOrSpread } from '@swc/core';
import { z } from 'zod';

export const PROVIDER_SUITES = 'tests/api/c40-provider-suites.json';
export const PROVIDER_RUNNER = 'tests/api/c40-password-set-provider-containers.mjs';
const providerInventory = z.strictObject({
  suites: z.array(z.string().regex(/^tests\/(?:[\w-]+\/)*[\w.-]+\.test\.tsx?$/u)).min(1),
});

function providerSpreadIsWired(spread: ExprOrSpread | undefined): boolean {
  const call = spread?.expression;
  if (
    !spread?.spread ||
    call?.type !== 'CallExpression' ||
    call.callee.type !== 'Identifier' ||
    call.callee.value !== 'readProviderSuites' ||
    call.arguments.length !== 1
  )
    return false;
  const cwd = call.arguments[0]?.expression;
  return (
    cwd?.type === 'CallExpression' &&
    cwd.arguments.length === 0 &&
    cwd.callee.type === 'MemberExpression' &&
    cwd.callee.object.type === 'Identifier' &&
    cwd.callee.object.value === 'process' &&
    cwd.callee.property.type === 'Identifier' &&
    cwd.callee.property.value === 'cwd'
  );
}

/** The approved runner must pass the inventory to its real child invocation, not merely mention it. */
function providerRunnerIsWired(source: string): boolean {
  const program = parseSync(source);
  const imported = program.body.some(
    (node) =>
      node.type === 'ImportDeclaration' &&
      node.source.value === '../../scripts/provider-suites.ts' &&
      node.specifiers.some(
        (specifier) =>
          specifier.type === 'ImportSpecifier' &&
          specifier.local.value === 'readProviderSuites' &&
          (!specifier.imported ||
            (specifier.imported.type === 'Identifier' &&
              specifier.imported.value === 'readProviderSuites')),
      ),
  );
  const proof = program.body.find((node) => node.type === 'TryStatement');
  const invocation = proof?.block.stmts
    .filter((node) => node.type === 'VariableDeclaration')
    .flatMap((node) => node.declarations)
    .find((node) => node.id.type === 'Identifier' && node.id.value === 'result')?.init;
  if (
    !imported ||
    invocation?.type !== 'CallExpression' ||
    invocation.callee.type !== 'Identifier' ||
    invocation.callee.value !== 'spawnSync'
  )
    return false;
  const executable = invocation.arguments[0]?.expression;
  const args = invocation.arguments[1]?.expression;
  if (
    executable?.type !== 'StringLiteral' ||
    executable.value !== 'corepack' ||
    args?.type !== 'ArrayExpression' ||
    args.elements.length !== 6
  )
    return false;
  const prefix = ['pnpm', 'exec', 'vitest', 'run', '--maxWorkers=2'];
  if (
    !prefix.every((value, index) => {
      const arg = args.elements[index];
      return (
        !arg?.spread && arg?.expression.type === 'StringLiteral' && arg.expression.value === value
      );
    })
  )
    return false;
  return providerSpreadIsWired(args.elements[5]);
}

/** The pinned provider runner and the retention check consume this same explicit inventory. */
export function readProviderSuites(root: string): string[] {
  const path = join(root, PROVIDER_SUITES);
  if (!existsSync(join(root, PROVIDER_RUNNER))) throw new Error(`${PROVIDER_RUNNER} is missing`);
  if (!providerRunnerIsWired(readFileSync(join(root, PROVIDER_RUNNER), 'utf8')))
    throw new Error(
      `${PROVIDER_RUNNER} does not run the shared provider inventory with two Vitest workers`,
    );
  const parsed = providerInventory.parse(JSON.parse(readFileSync(path, 'utf8')));
  if (new Set(parsed.suites).size !== parsed.suites.length)
    throw new Error(`${PROVIDER_SUITES} names a suite more than once`);
  return parsed.suites;
}
