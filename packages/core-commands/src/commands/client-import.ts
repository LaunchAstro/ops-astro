// SPDX-License-Identifier: AGPL-3.0-only
import { createHash } from 'node:crypto';
import {
  advisoryLock,
  listContacts,
  listBusinessServices,
  type TenantQuery,
} from '../../../core-records/src/index.ts';
import type { CommandContext } from './context.ts';
import type { RequestOf } from './handler-types.ts';
import { applied, refused, type HandlerOutcome } from './outcome.ts';
import { isCommandRefusal, refuseCommand, type CommandRefusal } from './refusal.ts';
import type { ImportCommandRunner } from './client-import-runner.ts';
import {
  clientFacts,
  contactFacts,
  importNames,
  importRow,
  type ImportRow,
} from './client-import-row.ts';
import { invalid } from './operands.ts';

const digest = (text: string): string => createHash('sha256').update(text).digest('hex');

/** The command receipt is the durable key mapping; only business-wide writers reach this lookup. */
async function existing(
  tx: TenantQuery,
  row: ImportRow,
  importKey: string | null,
): Promise<string | undefined> {
  if (importKey !== null) {
    const [match] = await tx.query<{ id: string }>(
      `select c.id from public.operations o
         join public.clients c on c.business_id = o.business_id and c.id = o.record_id
        where o.business_id = $1 and o.command = 'client.import' and o.outcome = 'applied'
          and o.result->'detail'->>'status' = 'created'
          and o.result->'detail'->>'importKey' = $2 limit 1`,
      [tx.businessId, importKey],
    );
    return match?.id;
  }
  const [match] = await tx.query<{ id: string }>(
    'select id from public.clients where business_id = $1 and lower(btrim(name)) = lower($2)',
    [tx.businessId, row.name],
  );
  if (match === undefined || !row.main_contact_email) return match?.id;
  const contacts = await listContacts(tx, match.id);
  return contacts.some(
    (contact) =>
      contact.isMain &&
      contact.email?.trim().toLowerCase() === row.main_contact_email?.toLowerCase(),
  )
    ? match.id
    : undefined;
}

async function linkClassifications(
  tx: TenantQuery,
  run: ImportCommandRunner,
  clientId: string,
  row: ImportRow,
  operation: (step: string) => string,
): Promise<CommandRefusal | undefined> {
  const tags = importNames(row.tags);
  for (const [index, name] of tags.entries()) {
    // oxlint-disable-next-line no-await-in-loop -- each existing command has its own audit and checks
    const tagged = await run({
      command: 'record.create',
      operationId: operation(`tag-${String(index)}`),
      type: 'client_tag',
      clientRecordId: clientId,
      fields: { name },
    });
    if (isCommandRefusal(tagged)) return tagged;
  }
  const wanted = importNames(row.services);
  const services = wanted.length === 0 ? [] : await listBusinessServices(tx);
  for (const [index, name] of wanted.entries()) {
    const service = services.find((one) => one.name.trim().toLowerCase() === name.toLowerCase());
    if (service === undefined)
      return refuseCommand(
        'SERVICE_NOT_FOUND',
        ['services'],
        ['A service name is unknown in this business. Choose names from service.list.'],
      );
    // oxlint-disable-next-line no-await-in-loop -- each service link is an existing command
    const linked = await run({
      command: 'record.link',
      operationId: operation(`service-${String(index)}`),
      recordId: clientId,
      serviceRecordId: service.recordId,
    });
    if (isCommandRefusal(linked)) return linked;
  }
  return undefined;
}

/** One row, made entirely by the existing commands in the caller's transaction. */
async function createRow(
  tx: TenantQuery,
  run: ImportCommandRunner,
  request: RequestOf<'client.import'>,
  row: ImportRow,
  importKey: string | null,
): Promise<HandlerOutcome> {
  const operation = (step: string) => `ci.${digest(`${request.operationId}:${step}`)}`;
  const made = await run({
    command: 'client.create',
    operationId: operation('client'),
    name: row.name,
  });
  if (isCommandRefusal(made)) return refused(made);
  const clientId = String(made.detail['clientId']);
  const fields = clientFacts(row);
  if (Object.keys(fields).length > 0) {
    const [record] = await tx.query<{ revision: string }>(
      'select revision::text as revision from public.records where business_id = $1 and id = $2',
      [tx.businessId, clientId],
    );
    const updated = await run({
      command: 'record.update',
      operationId: operation('facts'),
      recordId: clientId,
      expectedRevision: Number(record?.revision),
      fields,
    });
    if (isCommandRefusal(updated)) return refused(updated);
  }
  const contact = contactFacts(row);
  let contactsCreated = 0;
  if (Object.keys(contact).length > 0) {
    const added = await run({
      command: 'record.create',
      operationId: operation('contact'),
      type: 'person',
      clientRecordId: clientId,
      main: true,
      fields: contact,
    });
    if (isCommandRefusal(added)) return refused(added);
    contactsCreated = 1;
  }
  const extra = await linkClassifications(tx, run, clientId, row, operation);
  if (extra !== undefined) return refused(extra);
  return request.apply === true
    ? applied(clientId, null, { status: 'created', clientId, contactsCreated, importKey })
    : applied(null, null, { status: 'create', clientId: null, contactsCreated: 0 });
}

export async function importClient(
  tx: TenantQuery,
  context: CommandContext,
  request: RequestOf<'client.import'>,
): Promise<HandlerOutcome> {
  const run = context.importCommand;
  if (run === undefined || context.session.credentialScope !== undefined) {
    return refused(
      refuseCommand('DELEGATION_EXCLUDES_OPERATION', [], ['A person must import clients.']),
    );
  }
  const parsed = importRow(request.row);
  if ('refusal' in parsed) return refused(parsed.refusal);
  const { row } = parsed;
  if (importNames(row.tags).length > 50 || importNames(row.services).length > 50) {
    return refused(invalid('row', 'Keep each client to at most 50 tags and 50 services.'));
  }
  // Before any nested operation or chain lock; every import in this business sees its predecessor.
  await advisoryLock(tx, `client-import:${tx.businessId}`);
  const importKey = row.external_key ? digest(row.external_key) : null;
  const matched = await existing(tx, row, importKey);
  if (matched !== undefined)
    return applied(matched, null, { status: 'exists', clientId: matched, contactsCreated: 0 });
  return await createRow(tx, run, request, row, importKey);
}
