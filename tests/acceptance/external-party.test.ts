// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: its reason is in tests/db/suites-history.json
// R4 and I09 over HTTP: a real external party reads only its shared record.
// Enrolment and sharing use their owning interfaces, with no fixture rows.
// Assertions inspect the real application's responses.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { COMMAND_SURFACE, pathOf, type CommandName } from '../../packages/core-wire/src/surface.ts';
import { shareRecord } from '../../packages/core-records/src/authority/shares.ts';
import { grantReferenceMaker } from './reference-bodies.ts';
import {
  adminHooks,
  CLIENT_NOTE,
  DESCRIPTION,
  revocationBodies,
  seedRecords,
  SIBLING_TITLE,
  TEAM_NOTE,
  TITLE,
} from './external-party-records.ts';
import { createPositiveBody } from './role-case-positive-body.ts';
import { taskBodyContext } from './c80-bodies.ts';
import {
  bearer,
  call,
  createWorld,
  enrolExternal,
  personPath,
  serverUrl,
  type Answer,
  type Caller,
  type World,
} from './world.ts';

describe.skipIf(serverUrl === undefined)('R4: the external party over HTTP', () => {
  let world: World;
  let ext: Caller;
  let shared: string;
  let sibling: string;

  const as = async (who: Caller, name: CommandName, body: Record<string, unknown>) =>
    await call(world.api, personPath('alpha', pathOf(name)), body, bearer(who.token));

  const revisionOf = async (recordId: string): Promise<number> => {
    const read = await as(world.ada, 'task.read', { recordId });
    return Number((read.body['task'] as Record<string, unknown>)['revision']);
  };

  const share = async (sharer: Caller, recordId: string) =>
    await world.db.app.withBusiness(world.alpha, (tx) =>
      shareRecord(
        tx,
        { personId: sharer.personId as string, actorId: sharer.actorId as string },
        { collection: 'task', recordId, personId: ext.personId as string },
      ),
    );

  beforeAll(async () => {
    world = await createWorld('r4_external');
    ext = await enrolExternal(world);
    await grantReferenceMaker(world);

    ({ shared, sibling } = await seedRecords(world, as, revisionOf));
  });

  afterAll(async () => {
    await world?.close();
  });

  it('item 1: the login is refused until a share exists, and resolves once one does', async () => {
    const before = await as(ext, 'task.read', { recordId: shared });
    expect(before.code).toBe('AUTH_NO_MEMBERSHIP');

    // A member who may read but not share cannot mint one.
    const refused = await share(world.mia, shared);
    expect(refused).toMatchObject({ ok: false, refusal: { code: 'SCOPE_NOT_GRANTED' } });

    const issued = await share(world.ada, shared);
    expect(issued.ok).toBe(true);
    const again = await share(world.ada, shared);
    expect(again).toStrictEqual(issued);

    const rows = await world.db.app.withBusiness(world.alpha, (tx) =>
      tx.query<Record<string, unknown>>(
        `select subject_kind, scope_kind, scope_id, collection, action, granted_by_actor_id
           from grants where subject_id = $1 and revoked_at is null`,
        [ext.personId],
      ),
    );
    expect(rows).toEqual([
      {
        subject_kind: 'person',
        scope_kind: 'record',
        scope_id: shared,
        collection: 'task',
        action: 'read',
        granted_by_actor_id: world.ada.actorId,
      },
    ]);
  });

  it('item 2: task.read on the shared record is the shared fields and client comments only', async () => {
    const read = await as(ext, 'task.read', { recordId: shared });
    expect(read.status).toBe(200);
    const text = JSON.stringify(read.body);
    console.log(`R4 task.read body: ${text}`);

    const task = read.body['sharedTask'] as Record<string, unknown>;
    expect(read.body['task']).toBeUndefined();
    // I09: shared tasks expose the status label, never the internal state id.
    const admin = (await as(world.ada, 'task.read', { recordId: shared })).body['task'] as {
      readonly revision: number;
      readonly state: { readonly id: string; readonly label: string };
    };
    expect(admin.state.label).not.toBe('');
    expect(task).toStrictEqual({
      id: shared,
      // The record's version, which a permitted client comment needs (R2-AUTHORITY-36).
      revision: admin.revision,
      fields: { title: TITLE, state: admin.state.label },
      comments: [expect.objectContaining({ audience: 'client', body: CLIENT_NOTE })],
    });
    expect(text).not.toContain(admin.state.id);
    for (const secret of [DESCRIPTION, TEAM_NOTE, SIBLING_TITLE]) {
      expect(text).not.toContain(secret);
    }

    // The control: the admin's read of the same record carries all of it.
    const control = JSON.stringify((await as(world.ada, 'task.read', { recordId: shared })).body);
    for (const secret of [TITLE, DESCRIPTION, TEAM_NOTE, CLIENT_NOTE]) {
      expect(control).toContain(secret);
    }
  });

  it('item 2: the task fields come from the catalogue, so classifying one shows exactly it', async () => {
    // No operation reclassifies spine fields yet; restore this catalogue edit.
    const classify = async (key: string, visibility: 'shared' | 'internal') =>
      await world.db.app.withBusiness(world.alpha, (tx) =>
        tx.query(
          `update field_defs set visibility_class = $1
            where record_type_id = $2 and key = $3`,
          [visibility, world.spineAlpha.taskTypeId, key],
        ),
      );
    const fieldsRead = async () =>
      (
        (await as(ext, 'task.read', { recordId: shared })).body['sharedTask'] as {
          readonly fields: Readonly<Record<string, unknown>>;
        }
      ).fields;
    await classify('description', 'shared');
    try {
      expect(Object.keys(await fieldsRead()).toSorted()).toStrictEqual([
        'description',
        'state',
        'title',
      ]);
    } finally {
      await classify('description', 'internal');
    }
    await classify('title', 'internal');
    try {
      const fields = await fieldsRead();
      expect(Object.keys(fields)).toStrictEqual(['state']);
      expect(JSON.stringify(fields)).not.toContain(TITLE);
    } finally {
      await classify('title', 'shared');
    }
  });

  it('item 3: a sibling record and the board are NOT_FOUND, the queue is refused', async () => {
    const siblingRead = await as(ext, 'task.read', { recordId: sibling });
    const invented = await as(ext, 'task.read', { recordId: randomUUID() });
    const board = await as(ext, 'task.board', { board: null });
    const queue = await as(ext, 'task.queue', {});
    console.log(
      `R4 denials: sibling ${siblingRead.status} ${siblingRead.code}; invented ${invented.status} ` +
        `${invented.code}; board ${board.status} ${board.code}; queue ${queue.status} ${queue.code}`,
    );
    expect(siblingRead.code).toBe('NOT_FOUND');
    expect(board.code).toBe('NOT_FOUND');
    expect(queue.code).toBe('SCOPE_NOT_GRANTED');
    // A real sibling and an invented identifier answer the same thing.
    expect({ status: siblingRead.status, body: siblingRead.body }).toStrictEqual({
      status: invented.status,
      body: invented.body,
    });
    for (const answer of [siblingRead, board, queue]) {
      expect(JSON.stringify(answer.body)).not.toContain(SIBLING_TITLE);
      expect(JSON.stringify(answer.body)).not.toContain(TITLE);
    }
  });

  describe('item 3: every write is refused without changing the shared record', () => {
    let positiveBody: ReturnType<typeof createPositiveBody>;
    let revision: number;
    const REVOCATION_BODIES = revocationBodies();
    const allAnswers: [string, Answer][] = [];
    const attempted = new Set<CommandName>();
    // C23 self writes, including sign-out below, concern only the caller's account.
    const writes = COMMAND_SURFACE.filter(
      (declaration) => declaration.kind !== 'read' && declaration.authorisedOn !== 'self',
    );
    beforeAll(async () => {
      positiveBody = createPositiveBody({
        ...taskBodyContext(world, shared),
        assigneePersonId: world.mia.personId as string,
        asPerson: async (name, body) =>
          await as(world.ada, name, { operationId: randomUUID(), ...body }),
        freshTask: async (title) => {
          const made = await as(world.ada, 'task.create', {
            operationId: randomUUID(),
            fields: { title },
          });
          return { id: String(made.body['recordId']), revision: Number(made.body['revision']) };
        },
        ...adminHooks(world),
      });
      revision = await revisionOf(shared);
    }, 30_000);

    it.each(writes)(
      'refuses $name on authority with no disclosed content or record change',
      { concurrent: false, timeout: 30_000 },
      async (declaration) => {
        const answers: [string, Answer][] = [];
        const prepared = await positiveBody(declaration);
        // Revocations need their own row kind; a stray recordId fails before authority.
        const body =
          'body' in prepared
            ? prepared.body
            : (REVOCATION_BODIES[declaration.name] ?? {
                recordId: shared,
                expectedRevision: revision,
                fields: { title: 'from outside' },
              });
        const aimed =
          'recordId' in body && body['recordId'] !== shared
            ? [body, { ...body, recordId: shared, expectedRevision: revision }]
            : [body];
        for (const one of aimed) {
          // eslint-disable-next-line no-await-in-loop
          const answer = await as(ext, declaration.name, { operationId: randomUUID(), ...one });
          answers.push([
            `${declaration.name}${one['recordId'] === shared ? '@shared' : ''}`,
            answer,
          ]);
        }
        console.log(
          `R4 writes: ${answers.map(([name, answer]) => `${name} ${answer.status} ${answer.code}`).join('; ')}`,
        );
        for (const [name, answer] of answers) {
          expect(answer.code, name).not.toBe('ok');
          expect(answer.status, name).toBeGreaterThanOrEqual(400);
          expect(JSON.stringify(answer.body), name).not.toContain(TITLE);
          // Person-path lease writes are refused before authority; inbox.seen
          // reaches its handler, which hides items owned by someone else.
          if (name === 'inbox.seen') {
            expect(answer.code, name).toBe('NOT_FOUND');
          } else if (!/^task\.(pickup|handback)/u.test(name)) {
            expect(answer.code, name).toBe('SCOPE_NOT_GRANTED');
          }
        }
        expect(await revisionOf(shared)).toBe(revision);

        allAnswers.push(...answers);
        attempted.add(declaration.name);
      },
    );

    it("audits every write refusal and permits only the party's own sign-out", async () => {
      expect([...attempted].toSorted()).toStrictEqual(writes.map((one) => one.name).toSorted());

      const audited = await world.db.app.withBusiness(world.alpha, (tx) =>
        tx.query<{ readonly command: string; readonly outcome: string }>(
          `select command, outcome from audit_events where actor_id = $1`,
          [ext.actorId],
        ),
      );
      const refusedWrites = audited.filter(
        (row) => row.outcome === 'refused' && writes.some((one) => one.name === row.command),
      );
      expect(refusedWrites).toHaveLength(allAnswers.length);
      const appliedWrites = audited.filter(
        (row) => row.outcome !== 'refused' && writes.some((one) => one.name === row.command),
      );
      expect(appliedWrites).toStrictEqual([]);
      const refusedReads = audited.filter((row) => row.outcome === 'refused').map((r) => r.command);
      expect(refusedReads).toEqual(
        expect.arrayContaining(['task.read', 'task.board', 'task.queue']),
      );

      // Their own sign-out is theirs to record, and it moves nothing else.
      const signOut = await as(ext, 'session.end', { operationId: randomUUID() });
      expect(signOut.code).toBe('ok');
      expect(await revisionOf(shared)).toBe(revision);
    }, 30_000);
  });
});
