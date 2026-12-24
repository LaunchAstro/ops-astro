// SPDX-License-Identifier: AGPL-3.0-only
//
// CQ-6, the parts proved from the source and the surface table: no body cast
// at the boundary or in the preparation, every row describing its operands and
// the parse against them, and the identity, register, replay and settling
// written once. The behaviour on both prefixes is `tests/api/cq-6.test.ts`.

import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { type ESTree, parseSync, Visitor } from 'vite';
import { describe, expect, it } from 'vitest';
import { COMMAND_SURFACE, declarationOf } from '../../packages/core-wire/src/index.ts';
import { isReadName } from '../../packages/core-commands/src/index.ts';
import { parseRequest } from '../../packages/core-commands/src/commands/operands.ts';

const ROOT = join(import.meta.dirname, '..', '..');
const COMMANDS = join(ROOT, 'packages/core-commands/src/commands');
const source = (path: string): string => readFileSync(join(ROOT, path), 'utf8');
/** The code without its comments, so a comment naming a pattern is not a use of it. */
const code = (text: string): string =>
  text.replaceAll(/\/\*[\s\S]*?\*\//gu, '').replaceAll(/^\s*\/\/.*$/gmu, '');
const commandFiles = (): readonly string[] =>
  readdirSync(COMMANDS).filter((name) => name.endsWith('.ts'));
const filesUsing = (pattern: string): readonly string[] =>
  commandFiles().filter((name) =>
    code(readFileSync(join(COMMANDS, name), 'utf8')).includes(pattern),
  );

describe('CQ-6 no casts', () => {
  it('apps/api/app.ts casts no body to a request type', () => {
    const app = code(source('apps/api/app.ts'));
    for (const cast of ['as CommandRequest', 'as AgentRequest', 'as ReadRequest']) {
      expect(app, cast).not.toContain(cast);
    }
  });

  it('prepare.ts has no `as unknown as`', () => {
    expect(code(source('packages/core-commands/src/commands/prepare.ts'))).not.toContain(
      'as unknown as',
    );
  });
});

describe('CQ-6 operands described', () => {
  it('every write row describes its operands, and every read row has its catalogue row', () => {
    for (const row of COMMAND_SURFACE) {
      if (row.kind === 'read') expect(isReadName(row.name), row.name).toBe(true);
      else expect(row.operands, row.name).toBeTypeOf('object');
    }
  });

  it('a body that matches its row parses to the request; one that does not is refused by name', () => {
    const rank = declarationOf('task.rank');
    const good = {
      command: 'task.rank' as const,
      operationId: 'op-cq6-good',
      recordId: 'r',
      afterId: null,
    };
    expect(parseRequest(good, rank)).toStrictEqual({ request: good });
    const bad = { ...good, afterId: 5, beforeId: ['x'] };
    expect(parseRequest(bad, rank)).toMatchObject({
      refusal: { code: 'FIELD_VALUE_INVALID', names: ['afterId', 'beforeId'] },
      afterTarget: false,
    });
  });

  it('a mistyped required identifier is named alone, before a mistyped optional one', () => {
    const body = { command: 'task.decide' as const, operationId: 'op-cq6-dec' };
    expect(
      parseRequest(
        { ...body, gateId: 5, versionId: 'v', recipientPersonId: 5 },
        declarationOf('task.decide'),
      ),
    ).toMatchObject({ refusal: { names: ['gateId'] }, afterTarget: false });
  });
});

describe('CQ-6 operands refused after the target', () => {
  it('a mistyped non-identifier operand answers after the target, in its own fix', () => {
    const update = declarationOf('task.update');
    const parsed = parseRequest(
      {
        command: 'task.update' as const,
        operationId: 'op-cq6-map',
        recordId: 'r',
        fields: 'title',
      },
      update,
    );
    expect(parsed).toMatchObject({
      refusal: {
        code: 'FIELD_VALUE_INVALID',
        names: ['fields'],
        fixes: ['Send fields as an object of field keys to values, such as { title }.'],
      },
      afterTarget: true,
    });
  });

  it('a target that is not a string names nothing (root ruling 2)', () => {
    const parsed = parseRequest(
      { command: 'task.complete' as const, operationId: 'op-cq6-rec', recordId: 42 },
      declarationOf('task.complete'),
    );
    expect(parsed).toMatchObject({ refusal: { code: 'NOT_FOUND' }, afterTarget: true });
  });
});

function auditFields(event: ESTree.ObjectExpression, text: string) {
  function value(node: ESTree.Expression): string {
    if (node.type === 'Literal' && typeof node.value === 'string') {
      return JSON.stringify(node.value);
    }
    if (node.type === 'ConditionalExpression') {
      return `${value(node.consequent)} or ${value(node.alternate)}`;
    }
    if (
      node.type === 'ParenthesizedExpression' ||
      node.type === 'TSAsExpression' ||
      node.type === 'TSSatisfiesExpression' ||
      node.type === 'TSNonNullExpression' ||
      node.type === 'TSTypeAssertion'
    ) {
      return value(node.expression);
    }
    return text.slice(node.start, node.end);
  }

  let command = 'unknown';
  let outcome = 'unknown';
  for (const property of event.properties) {
    if (property.type === 'SpreadElement') {
      command = `...${value(property.argument)}`;
      outcome = 'inherited';
      continue;
    }
    const { key, computed } = property;
    const name =
      key.type === 'Literal' ? key.value : !computed && key.type === 'Identifier' && key.name;
    if (name === 'command') command = value(property.value);
    if (name === 'outcome') outcome = value(property.value);
  }
  return { command, outcome };
}

// Count calls, including repeated uses of one row. Only a known non-refusal
// can drop out of the check. An unfamiliar argument needs review.
function refusalSites(file: string, text: string): string[] {
  const parsed = parseSync(file, text, { lang: 'ts' });
  if (parsed.errors.length > 0) throw new Error(`${file} does not parse`);
  const sites: string[] = [];
  const functions: string[] = [];

  new Visitor({
    FunctionDeclaration(node) {
      functions.push(node.id?.name ?? 'anonymous');
    },
    'FunctionDeclaration:exit'() {
      functions.pop();
    },
    CallExpression({ callee, arguments: args }) {
      if (callee.type !== 'Identifier') return;
      const writer = callee.name;
      if (writer !== 'writeAuditEvent' && writer !== 'writeRefusedAuditEvent') return;
      const caller = functions.at(-1) ?? 'module';
      const event = args[1];
      const site = `${file} ${caller} -> ${writer}`;
      if (event?.type !== 'ObjectExpression') {
        sites.push(`${site} (indirect event)`);
        return;
      }
      const { command, outcome } = auditFields(event, text);
      if (writer === 'writeRefusedAuditEvent') {
        sites.push(`${site} ${command}`);
        return;
      }
      if (outcome === '"applied"' || outcome === '"failed"' || outcome === '"replayed"') return;
      if (
        file === 'audit.ts' &&
        caller === 'writeAppliedEvents' &&
        command === '...applied' &&
        outcome === 'inherited'
      ) {
        return;
      }
      sites.push(`${site} ${command} ${outcome}`);
    },
  }).visit(parsed.program);
  return sites;
}

describe('CQ-6 refusal scanner', () => {
  it('counts calls even when they share a row, and ignores unused refusal objects', () => {
    const row = "const row = { outcome: 'refused' };";
    const write = 'writeAuditEvent(tx, row);';
    expect(refusalSites('other.ts', row)).toEqual([]);
    expect(refusalSites('other.ts', row + write + write)).toHaveLength(2);
    const conditional =
      "writeAuditEvent(tx, { outcome: 'refused' in asked ? 'refused' : 'applied' });";
    const quoted = 'writeAuditEvent(tx, { "outcome": ("refused" as const) });';
    const literal = "writeAuditEvent(tx, { outcome: 'refused' });";
    expect(refusalSites('other.ts', conditional + literal)).toHaveLength(2);
    expect(refusalSites('other.ts', literal + quoted)).toEqual([
      'other.ts module -> writeAuditEvent unknown "refused"',
      'other.ts module -> writeAuditEvent unknown "refused"',
    ]);
    expect(() => refusalSites('broken.ts', 'const broken = ;')).toThrow('does not parse');
  });
});

describe('CQ-6 one envelope', () => {
  it('settles each command refusal through one helper and writes its event once', () => {
    const sites = commandFiles()
      .flatMap((file) => refusalSites(file, readFileSync(join(COMMANDS, file), 'utf8')))
      .toSorted();
    // Account operations, login provisioning and model calls can also refuse
    // outside the command register. Identify each by its caller and operation.
    expect(sites).toStrictEqual([
      'account-factor-judged.ts judged -> writeAuditEvent act "applied" or "refused"',
      'account-factor-orphan.ts reportOrphan -> writeRefusedAuditEvent ORPHANED',
      'availability.ts setOwnAvailability -> writeAuditEvent AVAILABILITY_COMMAND "applied" or "refused"',
      'conversation-context.ts markRefusedForPage -> writeAuditEvent REFUSED_CALL "refused"',
      'envelope.ts settle -> writeRefusedAuditEvent request.command',
      'envelope.ts writeRefusedAuditEvent -> writeAuditEvent ...event "refused"',
      'login-provision-settle.ts refuseHeld -> writeRefusedAuditEvent LOGIN_CREATE_OPERATION',
      'model-call.ts auditAs -> writeAuditEvent note.action note.outcome',
      'profiles.ts listStaffProfiles -> writeAuditEvent "profile.list" "refused" or "applied"',
      'profiles.ts saveOwnProfile -> writeAuditEvent "profile.set" "refused" or "applied"',
    ]);
  });

  it('the identity check, register lookup and replay each live in one file', () => {
    expect(filesUsing('OPERATION_ID.test(')).toStrictEqual(['requests.ts']);
    expect(filesUsing('await lookupAttempt(')).toStrictEqual(['envelope.ts']);
    expect(filesUsing("'OPERATION_ID_REUSED'")).toStrictEqual(['envelope.ts']);
    expect(filesUsing("'OPERATION_ID_REQUIRED'")).toStrictEqual(['envelope.ts']);
    expect(filesUsing("outcome: 'replayed'")).toStrictEqual(['envelope.ts']);
  });

  it('the agent envelope goes through the shared entry rather than its own copy', () => {
    const agent = code(source('packages/core-commands/src/commands/agent-envelope.ts'));
    expect(agent).toContain('await enter(');
    expect(agent).not.toContain('lookupAttempt');
  });
});
