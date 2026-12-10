// SPDX-License-Identifier: AGPL-3.0-only
//
// Docs, the thin slice (#2493 piece 1): the three write commands over the Docs store
// (`core-records/src/docs/store.ts`).
//
// The envelope has asked `docs:write` of the business; the store asks it again once its rows
// are held, so a grant revoked during the wait is `SCOPE_NOT_GRANTED`. A folder or page that is
// not in this business is `NOT_FOUND` on the field that named it, the answer a fabricated id
// gets, so a refusal never says whether another business has it. An update names the version it
// read; a page that has moved on is `VERSION_STALE`, and nothing is overwritten. A `folderId`
// moves the page to that folder of the business, as a save (#2514).
//
// An agent writes through the same three, under its delegation for the task it names
// (`docs-agent.ts`, #2519): the writer is the agent's actor with its delegating person's grants,
// and its rows name that task and delegation; an agent's move is asked the same way. A person
// names no task: a `taskId` on the person path is refused, never dropped.
//
// A `clientId` (#2930) opens that client's own folder: made the first time, the same folder
// every time after, its `detail` saying which. It takes the client's name at the top of the tree,
// so a `name` or `parentId` beside it is refused, never dropped; a client not of this business is
// `NOT_FOUND` on `clientId`. Only a person opens one: an agent naming a client is refused.

import {
  createDocsFolder,
  createDocsPage,
  DOCS_BODY_LIMIT,
  DOCS_NAME_LIMIT,
  DOCS_TITLE_LIMIT,
  docsBodyOf,
  docsNameOf,
  docsTitleOf,
  openClientDocsFolder,
  subjectsOf,
  updateDocsPage,
} from '../../../core-records/src/index.ts';
import type { DocsWriter, TenantQuery } from '../../../core-records/src/index.ts';
import type { CommandContext } from './context.ts';
import type { Handler } from './handler-types.ts';
import { applied, refused, type HandlerOutcome, type Refused } from './outcome.ts';
import { refuseCommand } from './refusal.ts';

export const invalid = (field: string, fix: string): HandlerOutcome =>
  refused(refuseCommand('FIELD_VALUE_INVALID', [field], [fix]));

export const notFound = (field: string, what: string): HandlerOutcome =>
  refused(
    refuseCommand('NOT_FOUND', [field], [`No ${what} of this business carries that identifier.`]),
  );

export const NOT_GRANTED: Refused = refused(
  refuseCommand(
    'SCOPE_NOT_GRANTED',
    [],
    ['no live grant covers it', 'ask a holder who may delegate'],
  ),
);

export const NAME_FIX: string = `Send name as text of 1 to ${DOCS_NAME_LIMIT} characters, with no control character.`;
const TITLE_FIX = `Send title as text of 1 to ${DOCS_TITLE_LIMIT} characters, with no control character.`;
const BODY_FIX = `Send body as Markdown text of at most ${DOCS_BODY_LIMIT} characters.`;

export const writerOf = (context: Pick<CommandContext, 'session'>): DocsWriter => ({
  actorId: context.session.actorId,
  subjects: subjectsOf(context.session),
});

type Sent<K extends 'docs.create_folder' | 'docs.create_page' | 'docs.update_page'> = Parameters<
  Handler<K>
>[2];

/** A person writes Docs as themselves: the task an agent names is never theirs to send. */
const PERSON_NAMES_NO_TASK = refused(
  refuseCommand(
    'COMMAND_BODY_INVALID',
    ['taskId'],
    ['Leave out taskId: an agent names the task it works under; a person writes as themselves.'],
  ),
);

export const fileDocsFolder: Handler<'docs.create_folder'> = async (tx, context, request) => {
  if (request.taskId !== undefined) return PERSON_NAMES_NO_TASK;
  return request.clientId === undefined
    ? await fileDocsFolderAs(tx, writerOf(context), request)
    : await openClientFolder(tx, writerOf(context), request);
};

/** A client's folder is named by the client and sits at the top: nothing else is sent with it. */
const CLIENT_FOLDER_ALONE = (field: 'name' | 'parentId'): HandlerOutcome =>
  refused(
    refuseCommand(
      'COMMAND_BODY_INVALID',
      [field],
      [`Leave out ${field}: a client's folder takes the client's name, at the top of Docs.`],
    ),
  );

async function openClientFolder(
  tx: TenantQuery,
  writer: DocsWriter,
  request: Sent<'docs.create_folder'>,
): Promise<HandlerOutcome> {
  if (request.name !== undefined) return CLIENT_FOLDER_ALONE('name');
  if (request.parentId !== undefined) return CLIENT_FOLDER_ALONE('parentId');
  const opened = await openClientDocsFolder(tx, writer, { clientId: String(request.clientId) });
  if (opened.kind === 'no-client') return notFound('clientId', 'client');
  if (opened.kind === 'not-granted') return NOT_GRANTED;
  return applied(null, null, { folderId: opened.folderId, created: opened.created });
}

/** An agent files into Docs; a client's own folder is opened by a person. */
const AGENT_NAMES_NO_CLIENT = refused(
  refuseCommand(
    'COMMAND_BODY_INVALID',
    ['clientId'],
    ["Leave out clientId: a person opens a client's folder; an agent files into folders."],
  ),
);

export const fileDocsPage: Handler<'docs.create_page'> = async (tx, context, request) =>
  request.taskId === undefined
    ? await fileDocsPageAs(tx, writerOf(context), request)
    : PERSON_NAMES_NO_TASK;

export const reviseDocsPage = async (
  tx: TenantQuery,
  context: CommandContext,
  request: Sent<'docs.update_page'>,
): Promise<HandlerOutcome> =>
  request.taskId === undefined
    ? await reviseDocsPageAs(tx, writerOf(context), request)
    : PERSON_NAMES_NO_TASK;

export async function fileDocsFolderAs(
  tx: TenantQuery,
  writer: DocsWriter,
  request: Sent<'docs.create_folder'>,
): Promise<HandlerOutcome> {
  if (request.clientId !== undefined) return AGENT_NAMES_NO_CLIENT;
  const name = docsNameOf(request.name);
  if (name === undefined) return invalid('name', NAME_FIX);
  const made = await createDocsFolder(tx, writer, {
    name,
    parentId: request.parentId ?? null,
  });
  if (made.kind === 'no-parent') return notFound('parentId', 'folder');
  if (made.kind === 'not-granted') return NOT_GRANTED;
  if (made.kind === 'taken') {
    return refused(
      refuseCommand(
        'UNIQUE_VALUE_TAKEN',
        ['name'],
        ['That folder already holds a folder of this name.'],
      ),
    );
  }
  return applied(null, null, { folderId: made.folderId });
}

export async function fileDocsPageAs(
  tx: TenantQuery,
  writer: DocsWriter,
  request: Sent<'docs.create_page'>,
): Promise<HandlerOutcome> {
  const title = docsTitleOf(request.title);
  if (title === undefined) return invalid('title', TITLE_FIX);
  const body = docsBodyOf(request.body);
  if (body === undefined) return invalid('body', BODY_FIX);
  const made = await createDocsPage(tx, writer, {
    folderId: request.folderId,
    title,
    body,
  });
  if (made.kind === 'no-folder') return notFound('folderId', 'folder');
  if (made.kind === 'not-granted') return NOT_GRANTED;
  return applied(null, null, { pageId: made.pageId, version: made.version });
}

export async function reviseDocsPageAs(
  tx: TenantQuery,
  writer: DocsWriter,
  request: Sent<'docs.update_page'>,
): Promise<HandlerOutcome> {
  const expected = request.expectedVersion;
  if (typeof expected !== 'number' || !Number.isSafeInteger(expected) || expected < 1) {
    return invalid('expectedVersion', 'Send expectedVersion as the version number you read.');
  }
  const title = request.title === undefined ? undefined : docsTitleOf(request.title);
  if (request.title !== undefined && title === undefined) return invalid('title', TITLE_FIX);
  const body = request.body === undefined ? undefined : docsBodyOf(request.body);
  if (request.body !== undefined && body === undefined) return invalid('body', BODY_FIX);
  if (title === undefined && body === undefined && request.folderId === undefined) {
    return invalid('body', 'Send a new body, a new title, a folderId, or any of them.');
  }
  const done = await updateDocsPage(tx, writer, {
    pageId: request.pageId,
    expectedVersion: expected,
    title,
    body,
    folderId: request.folderId,
  });
  if (done.kind === 'no-page') return notFound('pageId', 'page');
  if (done.kind === 'no-folder') return notFound('folderId', 'folder');
  if (done.kind === 'not-granted') return NOT_GRANTED;
  if (done.kind === 'stale') {
    return refused(
      refuseCommand(
        'VERSION_STALE',
        ['expectedVersion'],
        ['The page changed since you opened it. Read it again, then save your change on top.'],
      ),
    );
  }
  return applied(null, null, { pageId: request.pageId.toLowerCase(), version: done.version });
}
