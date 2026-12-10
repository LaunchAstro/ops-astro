// SPDX-License-Identifier: AGPL-3.0-only
//
// Docs, the agent path (#2519, #2493 piece 3; director's option A, round events
// 2026-11-15T10:37:31Z): the three Docs writes in the agent operation table, spread into
// `AGENT_OPERATIONS` with that table's own closure, kept apart for its line cap.
//
// Each is a `record` row on the task its body names in `taskId` (`subjectTask: 'task'`), so the
// agent reaches it only under a delegation minted for that task, and only one that carries
// `docs:write` itself: a delegation without the `docs` collection is refused
// DELEGATION_EXCLUDES_OPERATION before the delegation check (`agent-authority.ts`). No
// delegation reaches the business: the custody model is unchanged, and the one-task purpose is
// the ceiling it always was.
//
// The agent writes for its delegating person: the Docs store asks that person's `docs:write` at
// business scope once its rows are held (`core-records/src/docs/store.ts`), so the agent never
// holds more than the person, and the delegation is asked again after the last wait
// (`agent-standing.ts`). A task with a client is refused CLIENT_MODEL_USE_OFF before anything
// is written: an agent's note filed from a client's work would carry that client's material into
// the business's own Docs, which every `docs:read` holder reads. The first-client gate shuts
// client-data writes, and a Docs write reached here never holds a client's.
//
// The folder or version row names the task and the delegation (20261115112100), and the applied
// audit event names the task as its subject.
//
// The reads (#2522) are reached the same way: `docs.tree` and `docs.page` name the task, the
// delegation carries `docs`, the delegating person's `docs:read` is asked at business scope, and
// a client's task is refused before anything is read (director, round events 13:56:52Z): the
// business's Docs can hold other clients' material, which an agent on a client's work must not
// carry in.
//
// A client's own folder (#2930), and every folder and page under it, is left out of all of it:
// the agent's tree names none of them (nor the client's name or id), a page in one is the same
// NOT_FOUND a missing page is, and a write naming one as its folder, parent or page is refused
// NOT_FOUND on that field. A client's material filed there reaches no agent until an agent's reach
// honours that client's privacy.

import {
  clientFolderView,
  clientFoldersIn,
  delegatingSubjects,
  coveredAt,
  holdDocsPage,
  isUuid,
  readDocsTree,
  readPageOutsideClientFolders,
  readStands,
  treeWithout,
} from '../../../core-records/src/index.ts';
import type { Delegation, DocsWriter, TenantQuery } from '../../../core-records/src/index.ts';
import type { CommandName } from '../../../core-wire/src/index.ts';
import { judged, serveDelegated } from './agent-last-check.ts';
import type { AgentCall, AgentRequest, NoOperands } from './agent-call.ts';
import {
  NOT_GRANTED,
  fileDocsFolderAs,
  fileDocsPageAs,
  notFound,
  reviseDocsPageAs,
} from './docs.ts';
import { invalid } from './operands.ts';
import { applied, isRefused, refused, type HandlerOutcome, type JudgedLast } from './outcome.ts';
import { refuseCommand, refuseNotFound } from './refusal.ts';
import type { CommandRequest } from './requests.ts';

type DocsAgentName = Extract<
  CommandName,
  'docs.create_folder' | 'docs.create_page' | 'docs.update_page' | 'docs.tree' | 'docs.page'
>;

/** A Docs row: checked on the task its body names, and served on that task alone. */
export interface DocsAgentRow {
  readonly authority: 'record';
  readonly subjectTask: 'task';
  readonly replay: 'reauthorise' | 'serveAgain';
  readonly operands: () => NoOperands;
  readonly serve: (
    tx: TenantQuery,
    call: AgentCall,
    operands: NoOperands,
    delegation: Delegation,
    taskId: string | undefined,
  ) => Promise<JudgedLast>;
}

const NAME_THE_TASK = refused(
  invalid('taskId', 'Send taskId as the task you work under, the one your delegation names.'),
);

const CLIENT_TASK = refused(
  refuseCommand(
    'CLIENT_MODEL_USE_OFF',
    ['taskId'],
    [
      'This task is a client’s: an agent’s note from it would carry the client’s material into the business’s Docs.',
      'A person files it, with their own words.',
    ],
  ),
);

/** Whether the task holds a client, read under a `for share` hold, so no link lands meanwhile. */
async function holdsClient(tx: TenantQuery, taskId: string): Promise<boolean> {
  const [task] = await tx.query<{ readonly client: string | null }>(
    `select uuid_7 as client from public.records
      where business_id = $1 and id = $2::uuid for share`,
    [tx.businessId, taskId],
  );
  return task === undefined || task.client !== null;
}

/** One Docs write for a writer, over the body the envelope parsed against its surface row. */
type Write = (
  tx: TenantQuery,
  writer: DocsWriter,
  request: AgentRequest,
) => Promise<HandlerOutcome>;
type Of<K extends DocsAgentName> = CommandRequest & { readonly command: K };

/** What a Docs row does once its task is named, held and shown to hold no client. */
type Serve = (
  tx: TenantQuery,
  call: AgentCall,
  delegation: Delegation,
  taskId: string,
) => Promise<HandlerOutcome>;

const docsRow = (serve: Serve, replay: DocsAgentRow['replay']): DocsAgentRow => ({
  authority: 'record',
  subjectTask: 'task',
  replay,
  // Nothing refused before the delegation answers: a body naming no task, or one that is not
  // an identifier, is checked on no task and refused DELEGATION_OUT_OF_PURPOSE, as a foreign
  // and a fabricated one are (`namedTaskId`).
  operands: () => ({}),
  serve: serveDelegated(async (tx, call, _operands, delegation, taskId) => {
    // The check was made on this task (`namedTaskId`), never the body read again.
    if (taskId === undefined || !isUuid(taskId)) return NAME_THE_TASK;
    if (await holdsClient(tx, taskId)) return CLIENT_TASK;
    const outcome = await serve(tx, call, delegation, taskId);
    return judged(
      isRefused(outcome) ? outcome : { ...outcome, auditSubjectId: taskId },
      async () => {
        const stands = await coveredAt(
          tx,
          {
            subjects: await delegatingSubjects(tx, delegation),
            collection: 'docs',
            action: call.declaration.action,
          },
          null,
        );
        return stands ? undefined : NOT_GRANTED.refusal;
      },
    );
  }),
});

/** A write, as the delegating person, the row naming its task and delegation. */
const writeRow = (write: Write): DocsAgentRow =>
  docsRow(async (tx, { session, request }, delegation, taskId) => {
    const writer: DocsWriter = {
      actorId: session.actorId,
      subjects: await delegatingSubjects(tx, delegation),
      agent: { taskId, delegationId: delegation.id },
    };
    return await write(tx, writer, request);
  }, 'reauthorise');

/**
 * A read, once the delegating person's `docs:read` stands at business scope. Served again on
 * replay, never released as stored: the stored answer may predate a client on the task or a
 * narrowed grant, which a fresh read refuses (S2541-1).
 */
const readRow = (read: (tx: TenantQuery, request: AgentRequest) => Promise<HandlerOutcome>) =>
  docsRow(
    async (tx, { request }, delegation) =>
      (await readStands(tx, await delegatingSubjects(tx, delegation)))
        ? await read(tx, request)
        : NOT_GRANTED,
    'serveAgain',
  );

/**
 * The field of a write that names a folder under a client's, or undefined for none: the folders
 * and the page's folder read in one statement, and `left`, the folder the page sat in when it was
 * held, judged too, so a write never takes a page out of a client's folder.
 */
async function namesClientFolder(
  tx: TenantQuery,
  request: AgentRequest,
  left: string | undefined,
): Promise<{ readonly field: string; readonly what: string } | undefined> {
  const pageId = request['pageId'];
  const { held, pageFolderId } = await clientFolderView(
    tx,
    typeof pageId === 'string' ? pageId : undefined,
  );
  for (const field of ['parentId', 'folderId'] as const) {
    const named = request[field];
    if (typeof named === 'string' && held.has(named.toLowerCase()))
      return { field, what: 'folder' };
  }
  return [left, pageFolderId].some((folder) => folder !== undefined && held.has(folder))
    ? { field: 'pageId', what: 'page' }
    : undefined;
}

/**
 * A write that never reaches into a client's folder: one naming it is the fabricated id's answer.
 * The page it names is held first, so no person moves it while the write is judged. Asked again
 * once the store holds the write's rows, whatever it answered: a person's move of a folder into a
 * client's that committed meanwhile turns the answer, and the write rolls back with it.
 */
const outsideClientFolders =
  (write: Write): Write =>
  async (tx, writer, request) => {
    const pageId = request['pageId'];
    const left = await holdDocsPage(tx, typeof pageId === 'string' ? pageId : undefined);
    const before = await namesClientFolder(tx, request, left);
    if (before !== undefined) return notFound(before.field, before.what);
    const outcome = await write(tx, writer, request);
    const after = await namesClientFolder(tx, request, left);
    return after === undefined ? outcome : notFound(after.field, after.what);
  };

/** The business's tree, every client's folder and what is under it left out. */
const TREE_READ = readRow(async (tx) => {
  const tree = await readDocsTree(tx);
  return applied(null, null, { ...treeWithout(tree, clientFoldersIn(tree)) });
});

/** One page, the NOT_FOUND a made-up page gets when it is missing or under a client's folder. */
const PAGE_READ = readRow(async (tx, request) => {
  const pageId = request['pageId'];
  const document =
    typeof pageId === 'string' ? await readPageOutsideClientFolders(tx, pageId) : undefined;
  return document === undefined ? refused(refuseNotFound()) : applied(null, null, { document });
});

export const docsAgentRows = <T>(
  close: (typed: DocsAgentRow) => T,
): readonly (readonly [DocsAgentName, T])[] => [
  // The envelope has parsed each body against its surface row before `serve`.
  [
    'docs.create_folder',
    close(
      writeRow(
        outsideClientFolders(
          async (tx, writer, request) =>
            await fileDocsFolderAs(tx, writer, request as unknown as Of<'docs.create_folder'>),
        ),
      ),
    ),
  ],
  [
    'docs.create_page',
    close(
      writeRow(
        outsideClientFolders(
          async (tx, writer, request) =>
            await fileDocsPageAs(tx, writer, request as unknown as Of<'docs.create_page'>),
        ),
      ),
    ),
  ],
  [
    'docs.update_page',
    close(
      writeRow(
        outsideClientFolders(
          async (tx, writer, request) =>
            await reviseDocsPageAs(tx, writer, request as unknown as Of<'docs.update_page'>),
        ),
      ),
    ),
  ],
  ['docs.tree', close(TREE_READ)],
  ['docs.page', close(PAGE_READ)],
];
