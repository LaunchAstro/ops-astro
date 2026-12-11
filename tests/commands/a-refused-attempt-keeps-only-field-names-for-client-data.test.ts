// SPDX-License-Identifier: AGPL-3.0-only
//
// A refused attempt's audit row, for every command the catalogue holds, as `settle` hands it to
// the database: every refusal, on the person and the agent surfaces alike, is settled there. A
// client-data or invitation command's row keeps the names of the fields the attempt carried and none of their
// values, since a value sent to one may be a client's own text and the audit chain outlives the
// record. A made-up-safe command's row keeps names and values, for spoof forensics. A sealed body and
// a voice app copy keep nothing. The transaction records the insert and stands in for nothing
// else. Made-up ids and text only.

import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { settle } from '../../packages/core-commands/src/commands/envelope.ts';
import { auditAs } from '../../packages/core-commands/src/commands/model-call.ts';
import { UNKEPT_ATTEMPTS } from '../../packages/core-commands/src/commands/payload.ts';
import { refuseCommand } from '../../packages/core-commands/src/commands/refusal.ts';
import type { UncheckedRequest } from '../../packages/core-commands/src/commands/requests.ts';
import type { AuditNote } from '../../packages/core-custody/src/broker-types.ts';
import type { TenantQuery } from '../../packages/core-records/src/index.ts';
import { COMMAND_EFFECTS, classOf, type CommandName } from '../../packages/core-wire/src/index.ts';

const COMMANDS = Object.keys(COMMAND_EFFECTS) as CommandName[];
const KEPT = COMMANDS.filter((name) => !UNKEPT_ATTEMPTS.has(name));
const CLIENT_DATA = KEPT.filter((name) => classOf(COMMAND_EFFECTS[name]) !== 'made-up-safe');
const OTHER = KEPT.filter((name) => classOf(COMMAND_EFFECTS[name]) === 'made-up-safe');

/** Two system-owned fields, one holding a client's text as the voice app's answers do. */
function spoof(canary: string): Record<string, unknown> {
  return {
    createdAt: { main: `${canary} Pty Ltd`, followup: '', note: '' },
    actorId: canary,
  };
}

/** A transaction that records the `attempted` value of each audit row it is asked to insert. */
function recording(): { readonly tx: TenantQuery; readonly inserted: unknown[] } {
  const inserted: unknown[] = [];
  const tx = {
    businessId: '11111111-1111-4111-8111-111111111111',
    query: (text: string, parameters: readonly unknown[] = []) => {
      if (text.includes('insert into audit_events')) inserted.push(parameters[9]);
      return Promise.resolve([{ id: randomUUID(), seq: '1', hash: '0'.repeat(64) }]);
    },
  } as unknown as TenantQuery;
  return { tx, inserted };
}

/** The `attempted` value of the one audit row `settle` inserted for this refused attempt. */
async function refusedRow(command: string, attempted: Record<string, unknown>): Promise<unknown> {
  const { tx, inserted } = recording();
  await settle(
    tx,
    { actorId: '22222222-2222-4222-8222-222222222222' },
    { command } as UncheckedRequest,
    'made-up-digest',
    refuseCommand('FIELD_NOT_WRITABLE', Object.keys(attempted), []),
    'none',
    attempted,
  );
  expect(inserted).toHaveLength(1);
  return inserted[0];
}

describe('a refused attempt keeps only field names for client-data and invitation commands', () => {
  it('reads its classes from the catalogue, the voice answer and the task writes among client data', () => {
    expect(CLIENT_DATA).toContain('questionnaire.answer');
    expect(CLIENT_DATA).toContain('task.update');
    expect(CLIENT_DATA).toContain('task.decide');
    expect(CLIENT_DATA).toContain('task.observe');
    expect(CLIENT_DATA).toContain('client_login.invite');
    expect(CLIENT_DATA).toContain('client_login.resend');
    expect(OTHER.length).toBeGreaterThan(0);
  });

  it.each(CLIENT_DATA)('%s keeps the field names, sorted, and no value', async (name) => {
    const canary = `canary-${randomUUID()}`;
    const row = await refusedRow(name, spoof(canary));
    expect(row).toStrictEqual({ keys: ['actorId', 'createdAt'] });
    expect(JSON.stringify(row)).not.toContain(canary);
  });

  it('keeps only names for a command the catalogue does not know', async () => {
    const canary = `canary-${randomUUID()}`;
    const row = await refusedRow('made.up_command', spoof(canary));
    expect(row).toStrictEqual({ keys: ['actorId', 'createdAt'] });
  });

  it.each(['client_tag.rename', 'client_tag.delete'] as const)(
    '%s keeps no caller-supplied tag name in a refused audit row',
    async (name) => {
      const canary = `client-tag-${randomUUID()}`;
      expect(await refusedRow(name, { name: canary })).toStrictEqual({ keys: ['name'] });
    },
  );

  it.each(OTHER)('%s keeps the field names with their values', async (name) => {
    const attempted = spoof(`canary-${randomUUID()}`);
    expect(await refusedRow(name, attempted)).toStrictEqual(attempted);
  });

  it.each([...UNKEPT_ATTEMPTS])('%s keeps nothing of the attempt', async (name) => {
    expect(await refusedRow(name, spoof(`canary-${randomUUID()}`))).toBeNull();
  });
});

describe('a client-data refusal keeps a server fact only where its value can hold no text', () => {
  it('keeps a server fact beside the names where the value can hold no text', async () => {
    const delegationId = randomUUID();
    expect(await refusedRow('task.decide', { delegationId })).toStrictEqual({
      delegationId,
      keys: ['delegationId'],
    });
    expect(
      await refusedRow('task.observe', { observedMinor: 3_200, costMinor: 700 }),
    ).toStrictEqual({ observedMinor: 3_200, costMinor: 700, keys: ['costMinor', 'observedMinor'] });
  });

  it.each([
    ['text', (canary: string) => `${canary} Pty Ltd`],
    ['a number in text', () => '3200'],
    ['an identifier with text after it', (canary: string) => `${randomUUID()} ${canary}`],
    ['an object', (canary: string) => ({ main: canary })],
  ])('keeps only the name of a server fact holding %s', async (_case, make) => {
    const canary = `canary-${randomUUID()}`;
    const row = await refusedRow('task.decide', {
      delegationId: make(canary),
      observedMinor: make(canary),
    });
    expect(row).toStrictEqual({ keys: ['delegationId', 'observedMinor'] });
  });
});

/** The `attempted` value of the one audit row the model call broker wrote for this event. */
async function brokerRow(note: AuditNote): Promise<unknown> {
  const { tx, inserted } = recording();
  await auditAs('22222222-2222-4222-8222-222222222222')(tx, note);
  expect(inserted).toHaveLength(1);
  return inserted[0];
}

describe("a model call broker's refused event keeps no text a caller chose", () => {
  it('keeps the name of an operation the catalogue does not hold, never the operation', async () => {
    const callId = randomUUID();
    const canary = `canary-${randomUUID()} Pty Ltd`;
    const row = await brokerRow({
      action: 'model.call_refused',
      outcome: 'refused',
      refusalCode: 'OPERATION_NOT_CATALOGUED',
      detail: { callId, operation: canary, code: 'OPERATION_NOT_CATALOGUED' },
    } as AuditNote);
    expect(row).toStrictEqual({ callId, keys: ['callId', 'code', 'operation'] });
    expect(JSON.stringify(row)).not.toContain(canary);
  });

  it('keeps the call, message and amounts a held or lost call names, by value', async () => {
    const callId = randomUUID();
    const messageId = randomUUID();
    const row = await brokerRow({
      action: 'model.call_held',
      outcome: 'refused',
      refusalCode: 'LIABILITY_UNKNOWN',
      detail: {
        callId,
        messageId,
        operation: 'made.up_answer',
        heldMinor: 500,
        observedMinor: 1_000,
      },
    } as AuditNote);
    expect(row).toStrictEqual({
      callId,
      messageId,
      heldMinor: 500,
      observedMinor: 1_000,
      keys: ['callId', 'heldMinor', 'messageId', 'observedMinor', 'operation'],
    });
  });

  it('keeps nothing on an event that is not a refusal', async () => {
    const row = await brokerRow({
      action: 'model.call_dispatched',
      outcome: 'applied',
      refusalCode: null,
      detail: { callId: randomUUID(), operation: 'made.up_answer' },
    } as unknown as AuditNote);
    expect(row).toBeNull();
  });
});
