// SPDX-License-Identifier: AGPL-3.0-only
/* eslint-disable max-lines -- one ticket's named cases over one seeded world */
//
// C41-A: new client onboarding, template to tasks, and the step results the
// onboarding skill writes, over HTTP against a real database. Each case is
// named after the acceptance line or supporting checklist line it proves
// (U38, #495). The lines that wait on work not built yet (the run, the inbox
// raise, the email send path, the first-client gate, the kit look) are held,
// named, in `c41-a-held.test.ts`.
//
// Client B's name carries a planted canary and one step result carries a
// planted secret, so the isolation and canary cases can look for them where
// they must not be.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { enrol, grantTo, installSpine, type Member } from '../commands/fixture.ts';
import { insertBusiness } from '../identity/fixture.ts';
import { meetAtLock } from '../support/at-once.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { hold } from '../support/lock-waits.ts';
import { authorised, post, tokenFor, type Answer } from '../api/fixture.ts';
import { createControls, type Controls } from '../api/controls-fixture.ts';
import { COMMAND_SURFACE, pathOf } from '../../packages/core-wire/src/surface.ts';
import { connect } from '../../packages/core-records/src/tenancy/database.ts';
import {
  ONBOARDING_TEMPLATES,
  purgeTrashedRecords,
} from '../../packages/core-records/src/index.ts';

const serverUrl = databaseUrlFromEnvironment();
const RECORD_CANARY = `record-canary-${randomUUID()}`;
const SECRET_CANARY = `sk_live_${randomUUID().replaceAll('-', '')}`;

// How a step's result and a restart lock the onboarding (`lockStepOfTask`).
const ONBOARDING_LOCK = 'from public.onboardings where business_id = $1 and id = $2 for update';

const path = (business: string, name: string): string =>
  `/api/b/${business}/${name.replace('.', '/')}`;

const detail = (answer: Answer): Record<string, unknown> =>
  (answer.body['detail'] ?? {}) as Record<string, unknown>;

// A task read answers `{ task }`, the detail carrying its comments.
const commentBodies = (read: Record<string, unknown>): readonly string[] =>
  (
    ((read['task'] as Record<string, unknown> | undefined)?.['comments'] ?? []) as readonly Record<
      string,
      unknown
    >[]
  ).map((one) => String(one['body']));

// What `onboarding.read` answered (#4199): the onboarding, and its steps.
const onboardingIn = (answer: Answer): Record<string, unknown> | null => {
  expect(answer.status, JSON.stringify(answer.body)).toBe(200);
  return answer.body['onboarding'] as Record<string, unknown> | null;
};
const readSteps = (answer: Answer): readonly Record<string, unknown>[] =>
  (onboardingIn(answer)?.['steps'] ?? []) as readonly Record<string, unknown>[];

interface StepView {
  readonly key: string;
  readonly phase: string;
  readonly kind: 'agent' | 'person' | 'client';
  readonly taskId: string;
  readonly dependsOn: readonly string[];
  readonly state: string;
}

// eslint-disable-next-line max-lines-per-function -- one world, the cases that share it
describe.skipIf(serverUrl === undefined)('C41-A new client onboarding', () => {
  let controls: Controls;
  let admin: Member;
  let recordOnly: Member;
  let taskOnly: Member;
  let clientAWriter: Member;
  let bravoAdmin: Member;
  let bravoWriter: Member;
  const answers: Answer[] = [];
  const said: string[] = [];

  const as = async (
    who: Member,
    name: string,
    body: Readonly<Record<string, unknown>>,
    business = 'alpha',
  ): Promise<Answer> => {
    const answer = await post(
      controls.api,
      path(business, name),
      { operationId: randomUUID(), ...body },
      authorised(await tokenFor(who.presented.subject)),
    );
    answers.push(answer);
    return answer;
  };

  const newClient = async (name: string, who = admin): Promise<string> => {
    const answer = await as(who, 'record.create', { type: 'client', fields: { name } });
    expect(answer.status).toBe(200);
    return String(detail(answer)['recordId']);
  };

  const start = async (clientId: string, who = admin): Promise<Answer> =>
    await as(who, 'onboarding.start', { clientId, templateKey: 'standard' });

  const stepsOf = (answer: Answer): readonly StepView[] =>
    detail(answer)['steps'] as readonly StepView[];

  const result = async (
    who: Member,
    taskId: string,
    outcome: 'done' | 'failed',
    text: string,
  ): Promise<Answer> =>
    await as(who, 'onboarding.step_result', { recordId: taskId, outcome, result: text });

  const readTask = async (who: Member, taskId: string): Promise<Record<string, unknown>> => {
    const answer = await as(who, 'task.read', { recordId: taskId });
    expect(answer.status).toBe(200);
    return answer.body;
  };

  // An agent picked up on this task: its delegation's purpose is the task. The
  // agent holds one live delegation per purpose, so each case names its own.
  const delegateOn = async (taskId: string, purpose = 'onboarding_step'): Promise<string> => {
    const task = await controls.fixture.db.admin.execute<{ readonly revision: string }>(
      'select revision::text as revision from public.records where id = $1',
      [taskId],
    );
    const proposal = await controls.propose(taskId, Number(task[0]?.revision), purpose);
    const picked = await controls.pickup(await controls.approve(proposal));
    return String(picked['credential']);
  };

  const asAgentWith = async (
    credential: string,
    name: string,
    body: Readonly<Record<string, unknown>>,
  ): Promise<Answer> => {
    const answer = await controls.asAgent(name, { operationId: randomUUID(), ...body }, credential);
    answers.push(answer);
    return answer;
  };

  const asDelegatedAgent = async (
    taskId: string,
    body: Readonly<Record<string, unknown>>,
  ): Promise<Answer> => await asAgentWith(await delegateOn(taskId), 'onboarding.step_result', body);

  // Each step of an onboarding as it stands now, and its first ready agent step.
  const stepStates = async (started: Answer): Promise<readonly Record<string, unknown>[]> => [
    ...(await controls.fixture.db.admin.execute<Record<string, unknown>>(
      `select step_key, kind, state, failures, task_id::text as task_id
         from public.onboarding_steps where onboarding_id = $1 order by position`,
      [String(detail(started)['onboardingId'])],
    )),
  ];
  const readyAgentStep = async (started: Answer): Promise<string> => {
    const found = (await stepStates(started)).find(
      (one) => one['kind'] === 'agent' && one['state'] === 'ready',
    );
    expect(found).toBeDefined();
    return String(found?.['task_id']);
  };

  // A step of this onboarding that takes a result now, read at the time
  // (earlier cases close steps of the shared onboardings).
  const readyStep = async (started: Answer): Promise<string> => {
    const rows = await controls.fixture.db.admin.execute<{ readonly task_id: string }>(
      `select task_id from public.onboarding_steps
        where onboarding_id = $1 and state = 'ready' order by position limit 1`,
      [String(detail(started)['onboardingId'])],
    );
    return String(rows[0]?.task_id);
  };

  const tableRows = async (table: string): Promise<number> =>
    await controls.count(`select count(*) as n from public.${table}`, []);

  let clientA: string;
  let clientB: string;
  let startedA: Answer;
  let startedB: Answer;

  // eslint-disable-next-line max-lines-per-function -- the world, built in one place
  beforeAll(async () => {
    const out = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      said.push(String(chunk));
      return true;
    });
    const err = vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
      said.push(String(chunk));
      return true;
    });
    afterAll(() => {
      out.mockRestore();
      err.mockRestore();
    });
    controls = await createControls('c41a');
    const { db, business } = controls.fixture;
    admin = controls.manager;
    recordOnly = await enrol(db.app, business, 'recordonly');
    taskOnly = await enrol(db.app, business, 'taskonly');
    clientAWriter = await enrol(db.app, business, 'clientawriter');
    const whole = { kind: 'business', id: null } as const;
    await db.app.withBusiness(business, async (tx) => {
      await grantTo(tx, admin, 'write', whole, false, 'record');
      await grantTo(tx, recordOnly, 'write', whole, false, 'record');
      await grantTo(tx, recordOnly, 'read', whole, false, 'task');
      await grantTo(tx, taskOnly, 'write', whole, false, 'task');
    });
    clientA = await newClient('Made-up Client A');
    clientB = await newClient(`Client B ${RECORD_CANARY}`);
    await db.app.withBusiness(business, async (tx) => {
      const partyA = { kind: 'party', id: clientA } as const;
      await grantTo(tx, clientAWriter, 'write', partyA, false, 'task');
    });
    startedA = await start(clientA);
    startedB = await start(clientB);

    const bravo = await insertBusiness(db.app, 'bravo');
    await installSpine(db.app, bravo);
    bravoAdmin = await enrol(db.app, bravo, 'bravoadmin');
    bravoWriter = await enrol(db.app, bravo, 'bravowriter');
    await db.app.withBusiness(bravo, async (tx) => {
      await grantTo(tx, bravoAdmin, 'write', whole, false, 'record');
      await grantTo(tx, bravoAdmin, 'manage', whole, false, 'task');
      // May write a step in bravo, so a refusal over alpha's is the business's, not the grant's.
      await grantTo(tx, bravoWriter, 'write', whole, false, 'task');
    });
  });

  afterAll(async () => {
    await controls.drop();
  });

  it('C41-A owner check: Start onboarding for a made-up client lays its tasks out in phases, first agent step first', () => {
    expect(startedA.status, JSON.stringify(startedA.body)).toBe(200);
    const steps = stepsOf(startedA);
    const template = ONBOARDING_TEMPLATES['standard'];
    expect(template).toBeDefined();
    expect(detail(startedA)['templateVersion']).toBe(template?.version);
    expect(steps.map((one) => one.key)).toStrictEqual(template?.steps.map((one) => one.key));
    // Phases in the template's order, never interleaved.
    const phases = steps.map((one) => one.phase);
    const firstSeen = [...new Set(phases)];
    expect(phases).toStrictEqual(firstSeen.flatMap((p) => phases.filter((one) => one === p)));
    expect(firstSeen.length).toBeGreaterThan(1);
    // The first step that can move is an agent step, ready; everything that
    // depends on an open step waits.
    expect(steps.find((one) => one.state === 'ready')?.kind).toBe('agent');
    for (const one of steps) {
      expect(one.state).toBe(one.dependsOn.length === 0 ? 'ready' : 'blocked');
    }
  });

  it('CS-15.2 start onboarding: the client record, the chosen template, and tasks on that client in phases, each with its kind and dependencies', async () => {
    // The client record is 0055's `clients` row, the one a task's client link names.
    const rows = await controls.fixture.db.admin.execute<{ readonly name: string }>(
      'select name from public.clients where id = $1',
      [clientA],
    );
    expect(rows[0]).toStrictEqual({ name: 'Made-up Client A' });
    const steps = stepsOf(startedA);
    const keys = new Set(steps.map((one) => one.key));
    for (const one of steps) {
      expect(['agent', 'person', 'client']).toContain(one.kind);
      for (const needed of one.dependsOn) expect(keys.has(needed)).toBe(true);
      // eslint-disable-next-line no-await-in-loop -- one task read per step
      const task = await readTask(admin, one.taskId);
      expect(String((task['task'] as Record<string, unknown>)['title'])).toContain(one.phase);
      // The party link is not on the task detail; its slot is.
      // eslint-disable-next-line no-await-in-loop -- one task per step
      const link = await controls.fixture.db.admin.execute<{ readonly client: string }>(
        'select uuid_7::text as client from public.records where id = $1',
        [one.taskId],
      );
      expect(link[0]?.client).toBe(clientA);
    }
    expect(new Set(steps.map((one) => one.kind))).toStrictEqual(
      new Set(['agent', 'person', 'client']),
    );
  });

  it('C41-A template site-setup line: sites the agency builds or hosts send frame-ancestors for the product and load the review embed', () => {
    const line = ONBOARDING_TEMPLATES['standard']?.steps.find((one) => one.key === 'site-setup');
    expect(line?.kind).toBe('person');
    expect(line?.title).toMatch(/frame-ancestors/u);
    expect(line?.title).toMatch(/review embed script/u);
    expect(stepsOf(startedA).some((one) => one.key === 'site-setup')).toBe(true);
  });

  it('C41-A every change recorded: the client record, the start, each task and each result read back, audited on the chain', async () => {
    const steps = stepsOf(startedA);
    const onboardingId = String(detail(startedA)['onboardingId']);
    const onboarding = await controls.fixture.db.admin.execute<{
      readonly client_id: string;
      readonly started_by_actor_id: string;
      readonly template_key: string;
      readonly template_version: number;
    }>(
      `select client_id, started_by_actor_id, template_key, template_version
         from public.onboardings where id = $1`,
      [onboardingId],
    );
    expect(onboarding[0]).toStrictEqual({
      client_id: clientA,
      started_by_actor_id: admin.actorId,
      template_key: 'standard',
      template_version: ONBOARDING_TEMPLATES['standard']?.version,
    });
    const stepRows = await controls.count(
      'select count(*) as n from public.onboarding_steps where onboarding_id = $1',
      [onboardingId],
    );
    expect(stepRows).toBe(steps.length);
    const first = steps.find((one) => one.state === 'ready');
    expect((await result(admin, String(first?.taskId), 'done', 'Checked')).status).toBe(200);
    for (const command of ['record.create', 'onboarding.start', 'onboarding.step_result']) {
      // eslint-disable-next-line no-await-in-loop -- one command at a time
      const events = await controls.fixture.db.admin.execute<{ readonly hash: string }>(
        `select hash from public.audit_events
          where actor_id = $1 and command = $2 and outcome = 'applied'`,
        [admin.actorId, command],
      );
      expect(events.length, command).toBeGreaterThan(0);
      for (const event of events) expect(event.hash).toMatch(/^[0-9a-f]{64}$/u);
    }
  });

  it('C41-A every change recorded: each step task laid out by the start has its own applied event naming it', async () => {
    const taskIds = stepsOf(startedA).map((one) => one.taskId);
    const events = await controls.fixture.db.admin.execute<{
      readonly subject_record_id: string;
      readonly actor_id: string;
      readonly command: string;
    }>(
      `select subject_record_id::text, actor_id::text, command from public.audit_events
        where subject_record_id = any($1::uuid[]) and outcome = 'applied'
          and command = 'onboarding.start'`,
      [taskIds],
    );
    expect(events.map((one) => one.subject_record_id).toSorted()).toStrictEqual(taskIds.toSorted());
    expect(new Set(events.map((one) => one.actor_id))).toStrictEqual(new Set([admin.actorId]));
  });

  it('C41-A same transaction: a second start for the same client, or an unknown template, writes nothing', async () => {
    const before = [await tableRows('onboardings'), await tableRows('onboarding_steps')];
    const tasksBefore = await tableRows('records');
    const again = await start(clientA);
    expect(again.status).toBe(409);
    expect(again.body['code']).toBe('TRANSITION_NOT_PERMITTED');
    expect(await tableRows('records')).toBe(tasksBefore);
    const clientsBefore = await tableRows('clients');
    const fresh = await newClient('Made-up Client C');
    expect(await tableRows('clients')).toBe(clientsBefore + 1);
    // A client comes with its client record (#2642), the one records row a
    // new client adds; the refused start below adds none.
    expect(
      await controls.count(
        `select count(*) as n from public.records r
          join public.record_types t on t.id = r.record_type_id and t.key = 'client'
         where r.id = $1`,
        [fresh],
      ),
    ).toBe(1);
    const recordsBefore = await tableRows('records');
    expect(recordsBefore).toBe(tasksBefore + 1);
    const unknown = await as(admin, 'onboarding.start', {
      clientId: fresh,
      templateKey: 'no-such-template',
    });
    expect(unknown.status).toBe(422);
    expect(unknown.body['code']).toBe('FIELD_VALUE_INVALID');
    expect([await tableRows('onboardings'), await tableRows('onboarding_steps')]).toStrictEqual(
      before,
    );
    expect(await tableRows('records')).toBe(recordsBefore);
  });

  it('C41-A refusal record:write: without it a client is not created and onboarding does not start', async () => {
    const before = await tableRows('clients');
    const create = await as(taskOnly, 'record.create', { type: 'client', fields: { name: 'X' } });
    expect(create.status).toBe(403);
    expect(create.body['code']).toBe('SCOPE_NOT_GRANTED');
    const fresh = await newClient('Made-up Client D');
    const begin = await start(fresh, taskOnly);
    expect(begin.status).toBe(403);
    expect(begin.body['code']).toBe('SCOPE_NOT_GRANTED');
    expect(await tableRows('clients')).toBe(before + 1);
    expect(
      await controls.count('select count(*) as n from public.onboardings where client_id = $1', [
        fresh,
      ]),
    ).toBe(0);
  });

  it('C41-A refusal task:write: without it onboarding lays out no tasks and no step result is written', async () => {
    const fresh = await newClient('Made-up Client E');
    const before = await tableRows('records');
    const begin = await start(fresh, recordOnly);
    expect(begin.status).toBe(403);
    expect(begin.body['code']).toBe('SCOPE_NOT_GRANTED');
    expect(await tableRows('records')).toBe(before);
    const step = stepsOf(startedA).find((one) => one.state === 'blocked');
    const written = await result(recordOnly, String(step?.taskId), 'done', 'nope');
    expect(written.status).toBe(403);
    expect(written.body['code']).toBe('SCOPE_NOT_GRANTED');
  });

  it('C41-A step result on its task: an agent step, a person step and a client-wait step each read back from their own task', async () => {
    const fresh = await newClient('Made-up Client F');
    const started = await start(fresh);
    const steps = stepsOf(started);
    const agentStep = steps.find((one) => one.kind === 'agent' && one.dependsOn.length === 0);
    // The agent step, written by an agent under a live delegation on that task.
    const byAgent = await asDelegatedAgent(String(agentStep?.taskId), {
      recordId: agentStep?.taskId,
      outcome: 'done',
      result: 'Welcome email drafted for a person to send',
    });
    expect(byAgent.status, JSON.stringify(byAgent.body)).toBe(200);
    // Walk the rest in dependency order: each person and client step as the
    // steps it depends on close.
    const done = new Set([String(agentStep?.key)]);
    const written: Record<string, string> = {
      [String(agentStep?.taskId)]: 'Welcome email drafted for a person to send',
    };
    for (let pass = 0; pass < steps.length; pass += 1) {
      for (const one of steps) {
        if (done.has(one.key) || !one.dependsOn.every((key) => done.has(key))) continue;
        const text = `${one.kind} step ${one.key} closed`;
        // eslint-disable-next-line no-await-in-loop -- dependency order
        const answer = await result(admin, one.taskId, 'done', text);
        expect(answer.status, one.key).toBe(200);
        done.add(one.key);
        written[one.taskId] = text;
      }
    }
    expect(done.size).toBe(steps.length);
    for (const kind of ['agent', 'person', 'client'] as const) {
      const one = steps.find((step) => step.kind === kind);
      // eslint-disable-next-line no-await-in-loop -- one read per kind
      const read = await readTask(admin, String(one?.taskId));
      expect(commentBodies(read)).toContain(written[String(one?.taskId)]);
    }
    const state = await controls.fixture.db.admin.execute<{ readonly state: string }>(
      'select state from public.onboardings where id = $1',
      [String(detail(started)['onboardingId'])],
    );
    expect(state[0]?.state).toBe('done');
  });

  it('CS-15.4 a step whose dependencies are still open takes no result', async () => {
    const blocked = stepsOf(startedB).find((one) => one.state === 'blocked');
    const answer = await result(admin, String(blocked?.taskId), 'done', 'too early');
    expect(answer.status).toBe(409);
    expect(answer.body['code']).toBe('TRANSITION_NOT_PERMITTED');
  });

  it('CS-15.4 twice failed, it stops and reports on the task, and takes nothing more', async () => {
    const fresh = await newClient('Made-up Client G');
    const started = await start(fresh);
    const first = stepsOf(started).find((one) => one.state === 'ready');
    const taskId = String(first?.taskId);
    expect((await result(admin, taskId, 'failed', 'Provider timed out')).status).toBe(200);
    expect((await result(admin, taskId, 'failed', 'Provider timed out again')).status).toBe(200);
    const onboardingId = String(detail(started)['onboardingId']);
    const state = await controls.fixture.db.admin.execute<{ readonly state: string }>(
      'select state from public.onboardings where id = $1',
      [onboardingId],
    );
    expect(state[0]?.state).toBe('stopped');
    const bodies = commentBodies(await readTask(admin, taskId));
    expect(bodies.some((body) => /stopped after two failed attempts/iu.test(body))).toBe(true);
    const third = await result(admin, taskId, 'done', 'late');
    expect(third.status).toBe(409);
    expect(third.body['code']).toBe('TRANSITION_NOT_PERMITTED');
  });

  it('C41-A isolation: another business cannot start, write or see onboarding for these clients', async () => {
    const before = [await tableRows('onboardings'), await tableRows('onboarding_steps')];
    const foreign = await as(
      bravoAdmin,
      'onboarding.start',
      { clientId: clientA, templateKey: 'standard' },
      'bravo',
    );
    const fabricated = await as(
      bravoAdmin,
      'onboarding.start',
      { clientId: randomUUID(), templateKey: 'standard' },
      'bravo',
    );
    // The refusal itself, not only its likeness to a fabricated id's: a key
    // fault further in would answer both alike too.
    expect({ status: foreign.status, code: foreign.body['code'] }).toStrictEqual({
      status: 404,
      code: 'NOT_FOUND',
    });
    expect(foreign.status).toBe(fabricated.status);
    expect(foreign.body).toStrictEqual(fabricated.body);
    const step = stepsOf(startedA)[0];
    const written = await as(
      bravoAdmin,
      'onboarding.step_result',
      { recordId: step?.taskId, outcome: 'done', result: 'crossing' },
      'bravo',
    );
    expect([403, 404]).toContain(written.status);
    expect([await tableRows('onboardings'), await tableRows('onboarding_steps')]).toStrictEqual(
      before,
    );
    for (const answer of [foreign, fabricated, written]) {
      expect(JSON.stringify(answer.body)).not.toContain(clientA);
      expect(JSON.stringify(answer.body)).not.toContain(RECORD_CANARY);
    }
  });

  it('C41-A isolation: a holder scoped to one client writes its steps and never another client’s', async () => {
    const own = await result(clientAWriter, await readyStep(startedA), 'failed', 'Retry later');
    expect(own.status, JSON.stringify(own.body)).toBe(200);
    const foreign = await result(clientAWriter, await readyStep(startedB), 'done', 'crossing');
    expect(foreign.status).toBe(403);
    expect(foreign.body['code']).toBe('SCOPE_NOT_GRANTED');
    expect(JSON.stringify(foreign.body)).not.toContain(RECORD_CANARY);
    // Nor can it start another client's onboarding: it holds no record:write.
    const begin = await start(clientB, clientAWriter);
    expect(begin.status).toBe(403);
  });

  it('C41-A isolation: an agent under a live delegation for one task writes nothing on another client’s steps', async () => {
    // Its delegation is on one client's agent step, a task linked to that client;
    // client B's agent step is ready beside it, one it could close were it reachable.
    const ownTask = await readyAgentStep(await start(await newClient('Made-up Client Agent Side')));
    const credential = await delegateOn(ownTask, 'onboarding_crossing');
    const foreignTask = await readyAgentStep(startedB);
    const before = await stepStates(startedB);
    const commentsBefore = commentBodies(await readTask(admin, foreignTask));
    const rowsBefore = [await tableRows('onboardings'), await tableRows('onboarding_steps')];
    for (const [name, body] of [
      ['onboarding.step_result', { recordId: foreignTask, outcome: 'done', result: 'crossing' }],
      ['onboarding.start', { clientId: clientB, templateKey: 'standard' }],
      ['record.create', { type: 'client', fields: { name: 'agent made' } }],
    ] as const) {
      // eslint-disable-next-line no-await-in-loop -- one crossing at a time
      const answer = await asAgentWith(credential, name, body);
      expect(answer.status, name).toBe(403);
      expect(JSON.stringify(answer.body)).not.toContain(RECORD_CANARY);
      if (name === 'onboarding.step_result') {
        expect(answer.body['code']).toBe('DELEGATION_OUT_OF_PURPOSE');
      }
    }
    expect(await stepStates(startedB)).toStrictEqual(before);
    expect(commentBodies(await readTask(admin, foreignTask))).toStrictEqual(commentsBefore);
    // Nor anywhere else: no onboarding and no step was added by the three crossings.
    expect([await tableRows('onboardings'), await tableRows('onboarding_steps')]).toStrictEqual(
      rowsBefore,
    );
    // The control: the same credential records its own client's agent step.
    const own = await asAgentWith(credential, 'onboarding.step_result', {
      recordId: ownTask,
      outcome: 'done',
      result: 'own side',
    });
    expect(own.status, JSON.stringify(own.body)).toBe(200);
    expect(commentBodies(await readTask(admin, ownTask))).toContain('own side');
  });

  it('C41-A canary: a secret in a step result never reaches the audit payload, logs or another caller', async () => {
    const step = stepsOf(startedB).find((one) => one.state === 'ready');
    const written = await result(admin, String(step?.taskId), 'failed', `key ${SECRET_CANARY}`);
    expect(written.status).toBe(200);
    expect(JSON.stringify(written.body)).not.toContain(SECRET_CANARY);
    const audit = await controls.fixture.db.admin.execute<{ readonly row: string }>(
      `select row_to_json(a)::text as row from public.audit_events a`,
      [],
    );
    for (const one of audit) {
      expect(one.row).not.toContain(SECRET_CANARY);
      expect(one.row).not.toContain(RECORD_CANARY);
    }
    for (const answer of answers.filter((one) => one.status >= 400)) {
      expect(JSON.stringify(answer.body)).not.toContain(SECRET_CANARY);
    }
    expect(said.join('')).not.toContain(SECRET_CANARY);
  });

  it('C41-A nothing leaves before the gate: starting and stepping an onboarding plans no effect and opens no run', async () => {
    const effects = async (): Promise<readonly number[]> => [
      await tableRows('attempts'),
      await tableRows('reservations'),
    ];
    const before = await effects();
    const fresh = await newClient('Made-up Client H');
    const started = await start(fresh);
    const first = stepsOf(started).find((one) => one.state === 'ready');
    await result(admin, String(first?.taskId), 'done', 'Drafted');
    expect(await effects()).toStrictEqual(before);
  });

  it('C41-A parity: each new write is one surface row, reachable by API and command line alike', () => {
    const rows = Object.fromEntries(COMMAND_SURFACE.map((row) => [row.name, row]));
    // A delegation is narrowed to one task (0016), so none reaches a
    // business-wide create yet: a client and an onboarding's start are a
    // person's until the agent's reach widens (flagged against the ticket's
    // table, which allows an agent). record.create's agent row makes only a
    // contact, under a delegation for that client's record (#2644); a client
    // it refuses to any agent.
    expect(rows['record.create']).toMatchObject({
      kind: 'write',
      collection: 'record',
      action: 'write',
      agent: 'delegated',
    });
    expect(rows['onboarding.start']).toMatchObject({
      kind: 'write',
      collection: 'record',
      action: 'write',
      agent: 'never',
    });
    expect(rows['onboarding.step_result']).toMatchObject({
      kind: 'write',
      collection: 'task',
      action: 'write',
      agent: 'delegated',
    });
    expect(pathOf('onboarding.step_result')).toBe('/onboarding/step_result');
  });

  // #4199: `onboarding.read`. Each case lays out a client of its own.
  const readBack = async (who: Member, clientId: string, business = 'alpha'): Promise<Answer> =>
    await post(
      controls.api,
      path(business, 'onboarding.read'),
      { clientId },
      authorised(await tokenFor(who.presented.subject)),
    );
  /** A comment of the admin's own, against the task's revision as it stands, and seen to be stored. */
  const comment = async (taskId: string, body: string, commentType: string): Promise<void> => {
    const [task] = await controls.fixture.db.admin.execute<{ readonly revision: string }>(
      'select revision::text as revision from public.records where id = $1',
      [taskId],
    );
    const sent = await as(admin, 'task.comment', {
      recordId: taskId,
      expectedRevision: Number(task?.revision),
      audience: 'internal',
      commentType,
      body,
    });
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);
    expect(commentBodies(await readTask(admin, taskId))).toContain(body);
  };

  it('a client’s onboarding reads back in template order: titles, waits, whose move, and the last result', async () => {
    const client = await newClient('Made-up Client Read');
    const none = await readBack(admin, client);
    expect(onboardingIn(none)).toBeNull();
    expect(none.body).toMatchObject({ clientId: client, clientName: 'Made-up Client Read' });
    const started = await start(client);
    const laid = stepsOf(started);
    const template = ONBOARDING_TEMPLATES['standard'];
    const [first, second] = laid;
    const fresh = await readBack(recordOnly, client);
    expect(onboardingIn(fresh)).toMatchObject({
      onboardingId: detail(started)['onboardingId'],
      templateKey: 'standard',
      templateVersion: template?.version,
      state: 'running',
    });
    expect(readSteps(fresh)).toStrictEqual(
      laid.map((one, index) => ({
        key: one.key,
        taskId: one.taskId,
        title: `${one.phase}: ${template?.steps[index]?.title ?? ''}`,
        phase: one.phase,
        kind: one.kind,
        dependsOn: one.dependsOn,
        state: one.state,
        failures: 0,
        ownerPersonId: null,
        result: null,
      })),
    );
    const taskId = String(first?.taskId);
    expect((await result(admin, taskId, 'failed', 'No address yet')).status).toBe(200);
    expect(readSteps(await readBack(admin, client))[0]?.['result']).toBe('No address yet');
    expect((await result(admin, taskId, 'done', 'Draft written')).status).toBe(200);
    await comment(taskId, 'Not a result', 'note');
    const [one, two] = readSteps(await readBack(admin, client));
    expect(one).toMatchObject({ state: 'done', result: 'Draft written', ownerPersonId: null });
    // The person step it opened is the starter's move, as its inbox item says.
    expect(two).toMatchObject({
      key: second?.key,
      kind: 'person',
      state: 'ready',
      ownerPersonId: admin.personId,
    });
  });

  it('a comment sent as a system one is never shown as a step’s result, before one or after', async () => {
    const client = await newClient('Made-up Client Read Forged');
    const taskId = await readyAgentStep(await start(client));
    const shown = async () =>
      readSteps(await readBack(admin, client)).find((one) => one['taskId'] === taskId)?.['result'];
    await comment(taskId, 'Forged before', 'system');
    expect(await shown()).toBeNull();
    expect((await result(admin, taskId, 'done', 'The true result')).status).toBe(200);
    await comment(taskId, 'Forged after', 'system');
    expect(await shown()).toBe('The true result');
  });

  it('a step that stopped the onboarding shows its own last result, and nobody’s move', async () => {
    const client = await newClient('Made-up Client Read Stopped');
    const taskId = await readyAgentStep(await start(client));
    await result(admin, taskId, 'failed', 'First try');
    await result(admin, taskId, 'failed', 'Second try');
    const answer = await readBack(admin, client);
    expect(onboardingIn(answer)?.['state']).toBe('stopped');
    const steps = readSteps(answer);
    expect(steps.find((one) => one['taskId'] === taskId)).toMatchObject({
      state: 'stopped',
      result: 'Second try',
    });
    expect(steps.every((one) => one['ownerPersonId'] === null)).toBe(true);
  });

  it('a step whose task is in the trash or moved to another client is left out', async () => {
    const client = await newClient('Made-up Client Read Gaps');
    const [trashed, moved, ...kept] = stepsOf(await start(client));
    await controls.fixture.db.admin.execute(
      `update public.records set deleted_at = now(), deleted_by_actor_id = $2,
              trash_batch_id = gen_random_uuid() where id = $1`,
      [trashed?.taskId, admin.actorId],
    );
    await controls.fixture.db.admin.execute(
      `update public.records set data = jsonb_set(data, '{client}', to_jsonb($2::text))
        where id = $1`,
      [moved?.taskId, clientB],
    );
    const answer = await readBack(admin, client);
    // Out of the trash again: a purge counts every trashed task of the business.
    await controls.fixture.db.admin.execute(
      `update public.records set deleted_at = null, deleted_by_actor_id = null,
              trash_batch_id = null where id = $1`,
      [trashed?.taskId],
    );
    expect(readSteps(answer).map((one) => one['key'])).toStrictEqual(kept.map((one) => one.key));
  });

  it('who may read it: task.todos’ own answer for each caller, and nothing of the client in a refusal', async () => {
    const todos = async (who: Member, client: string, business = 'alpha') =>
      await post(
        controls.api,
        path(business, 'task.todos'),
        { client },
        authorised(await tokenFor(who.presented.subject)),
      );
    const both = async (who: Member, client: string, business: string) => {
      const read = await readBack(who, client, business);
      return { read, asked: await todos(who, client, business) };
    };
    const stranger = await enrol(
      controls.fixture.db.app,
      controls.fixture.business,
      'readstranger',
    );
    const refusals = [
      // A writer held to this very client, and a member holding nothing.
      { who: clientAWriter, client: clientB, business: 'alpha' },
      { who: clientAWriter, client: clientA, business: 'alpha' },
      { who: stranger, client: clientB, business: 'alpha' },
      // Another business, and an id that names nothing.
      { who: bravoAdmin, client: clientB, business: 'bravo' },
      { who: bravoAdmin, client: randomUUID(), business: 'bravo' },
      { who: admin, client: randomUUID(), business: 'alpha' },
    ];
    for (const { who, client, business } of refusals) {
      // eslint-disable-next-line no-await-in-loop -- one caller at a time
      const { read, asked } = await both(who, client, business);
      expect(read.status).toBeGreaterThanOrEqual(400);
      expect({ status: read.status, code: read.body['code'] }).toStrictEqual({
        status: asked.status,
        code: asked.body['code'],
      });
      expect(read.body['onboarding']).toBeUndefined();
      expect(JSON.stringify(read.body)).not.toContain(RECORD_CANARY);
    }
    const [foreign, made] = [
      await readBack(bravoAdmin, clientB, 'bravo'),
      await readBack(bravoAdmin, randomUUID(), 'bravo'),
    ];
    expect(foreign.body).toStrictEqual(made.body);
  });

  // #4236: the templates the read offers are the ones a press of Start would be let through with.
  it('a client without an onboarding offers its templates to a person who may start one, and none after', async () => {
    const client = await newClient('Made-up Client Offered');
    const offered = await readBack(admin, client);
    expect(onboardingIn(offered)).toBeNull();
    expect(offered.body['templates']).toStrictEqual(
      Object.values(ONBOARDING_TEMPLATES).map((template) => ({
        key: template.key,
        version: template.version,
        title: template.title,
        phases: [...new Set(template.steps.map((step) => step.phase))],
        tasks: template.steps.length,
      })),
    );
    const [first] = offered.body['templates'] as readonly { readonly key: string }[];
    const begun = await as(admin, 'onboarding.start', {
      clientId: client,
      templateKey: first?.key,
    });
    expect(begun.status).toBe(200);
    const after = await readBack(admin, client);
    expect(onboardingIn(after)).toMatchObject({ state: 'running' });
    expect(after.body['templates']).toStrictEqual([]);
  });

  it('no template is offered to a reader without both keys, nor for an archived client', async () => {
    const { app } = controls.fixture.db;
    const whole = { kind: 'business', id: null } as const;
    const noRecords = await enrol(app, controls.fixture.business, 'offernorecords');
    const oneClient = await enrol(app, controls.fixture.business, 'offeroneclient');
    const archiver = await enrol(app, controls.fixture.business, 'offerarchiver');
    const client = await newClient('Made-up Client Not Offered');
    await app.withBusiness(controls.fixture.business, async (tx) => {
      await grantTo(tx, archiver, 'manage', whole, false, 'record');
      await grantTo(tx, noRecords, 'read', whole, false, 'task');
      await grantTo(tx, noRecords, 'write', whole, false, 'task');
      // Both keys, the task one held to this client alone: the start asks it across the business.
      await grantTo(tx, oneClient, 'read', whole, false, 'task');
      await grantTo(tx, oneClient, 'write', whole, false, 'record');
      await grantTo(tx, oneClient, 'write', { kind: 'party', id: client }, false, 'task');
    });
    for (const who of [recordOnly, noRecords, oneClient]) {
      // eslint-disable-next-line no-await-in-loop -- one caller at a time
      const [seen, pressed] = [await readBack(who, client), await start(client, who)];
      expect(onboardingIn(seen)).toBeNull();
      expect(seen.body['templates']).toStrictEqual([]);
      expect(pressed.status).toBe(403);
    }
    const archived = await as(archiver, 'client.archive', { clientId: client });
    expect(archived.status, JSON.stringify(archived.body)).toBe(200);
    const [read, begun] = [await readBack(admin, client), await start(client)];
    expect(read.body['templates']).toStrictEqual([]);
    expect(begun.status).toBe(404);
  });

  it('a result is offered to whoever may record one at this client, while it runs', async () => {
    const { app } = controls.fixture.db;
    const whole = { kind: 'business', id: null } as const;
    const here = await enrol(app, controls.fixture.business, 'recordhere');
    const elsewhere = await enrol(app, controls.fixture.business, 'recordelsewhere');
    const client = await newClient('Made-up Client Recorded');
    await app.withBusiness(controls.fixture.business, async (tx) => {
      await grantTo(tx, here, 'read', whole, false, 'task');
      await grantTo(tx, here, 'write', { kind: 'party', id: client }, false, 'task');
      await grantTo(tx, elsewhere, 'read', whole, false, 'task');
      await grantTo(tx, elsewhere, 'write', { kind: 'party', id: clientB }, false, 'task');
    });
    const offered = async (who: Member): Promise<unknown> => {
      const answer = await readBack(who, client);
      expect(answer.status, JSON.stringify(answer.body)).toBe(200);
      return answer.body['mayRecord'];
    };
    // Nothing to record before it starts, whoever asks.
    expect(await offered(admin)).toBe(false);
    const taskId = await readyAgentStep(await start(client));
    expect([await offered(admin), await offered(here)]).toStrictEqual([true, true]);
    expect([await offered(recordOnly), await offered(elsewhere)]).toStrictEqual([false, false]);
    // The command agrees with the offer, on either side of it.
    expect((await result(elsewhere, taskId, 'failed', 'Not mine')).status).toBe(403);
    expect((await result(here, taskId, 'failed', 'First try')).status).toBe(200);
    const [tried] = readSteps(await readBack(here, client));
    expect(tried).toMatchObject({ taskId, state: 'ready', failures: 1, result: 'First try' });
    expect((await result(here, taskId, 'failed', 'Second try')).status).toBe(200);
    expect([await offered(admin), await offered(here)]).toStrictEqual([false, false]);
  });

  // Calls of the admin's that truly meet: each goes through a server with a connection of its own,
  // while another connection holds the onboarding until both are seen waiting for it.
  const meetAtOnboarding = async (
    taskId: string,
    name: string,
    bodies: readonly Readonly<Record<string, unknown>>[],
  ): Promise<readonly Answer[]> => {
    const { db, business } = controls.fixture;
    const bearer = authorised(await tokenFor(admin.presented.subject));
    const pools = bodies.map(() => connect(db.appUrl));
    try {
      const held = await hold(db.appUrl, business, async (tx) => {
        const rows = await tx.query(
          `select o.id from public.onboardings o
             join public.onboarding_steps s
               on s.business_id = o.business_id and s.onboarding_id = o.id
            where o.business_id = $1 and s.task_id = $2 for update of o`,
          [tx.businessId, taskId],
        );
        expect(rows).toHaveLength(1);
      });
      const calls = pools.map((pool, at) => async () => {
        const api = controls.fixture.compose(undefined, undefined, pool);
        const body = { operationId: randomUUID(), recordId: taskId, ...bodies[at] };
        return await post(api, path('alpha', name), body, bearer);
      });
      const met = await meetAtLock(db.admin, [held], ONBOARDING_LOCK, calls);
      answers.push(...met);
      return met;
    } finally {
      await Promise.all(pools.map(async (pool) => await pool.close()));
    }
  };

  // #4239: a stopped onboarding, its first step failed twice, each on a client of its own.
  const stoppedOn = async (
    name: string,
  ): Promise<{ readonly client: string; readonly taskId: string; readonly later: string }> => {
    const client = await newClient(name);
    const started = await start(client);
    const taskId = await readyAgentStep(started);
    expect((await result(admin, taskId, 'failed', 'First try')).status).toBe(200);
    expect((await result(admin, taskId, 'failed', 'Second try')).status).toBe(200);
    const later = stepsOf(started).find((one) => one.taskId !== taskId);
    return { client, taskId, later: String(later?.taskId) };
  };
  const restart = async (who: Member, recordId: string, business = 'alpha'): Promise<Answer> =>
    await as(who, 'onboarding.restart', { recordId }, business);
  const restartsSaid = async (taskId: string): Promise<number> => {
    const bodies = commentBodies(await readTask(admin, taskId));
    return bodies.filter((one) => one.startsWith('Onboarding restarted')).length;
  };

  it('a stopped onboarding restarts: its step is ready with a clean count, and its history stays', async () => {
    const { client, taskId } = await stoppedOn('Made-up Client Restarted');
    const stopped = await readBack(admin, client);
    expect(stopped.body).toMatchObject({ mayRecord: false, mayRestart: true });
    const answer = await restart(admin, taskId);
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    const read = await readBack(admin, client);
    expect(read.body).toMatchObject({ mayRecord: true, mayRestart: false });
    expect(onboardingIn(read)?.['state']).toBe('running');
    // The result shown is still the last try's: the restart's own words are not one.
    expect(readSteps(read).find((one) => one['taskId'] === taskId)).toMatchObject({
      state: 'ready',
      failures: 0,
      result: 'Second try',
    });
    const bodies = commentBodies(await readTask(admin, taskId));
    expect(bodies).toEqual(expect.arrayContaining(['First try', 'Second try']));
    expect(await restartsSaid(taskId)).toBe(1);
    // One more failure is the first again; a done result then moves on.
    expect(detail(await result(admin, taskId, 'failed', 'Third try'))['stopped']).toBe(false);
    expect((await result(admin, taskId, 'done', 'Fourth try')).status).toBe(200);
  });

  it('one that runs, a step that did not stop it, and an id that names nothing are refused, and nothing is written', async () => {
    const { client, taskId, later } = await stoppedOn('Made-up Client Restart Refused');
    const running = await readyAgentStep(await start(await newClient('Made-up Client Running')));
    for (const [recordId, status, code] of [
      [running, 409, 'TRANSITION_NOT_PERMITTED'],
      [later, 409, 'TRANSITION_NOT_PERMITTED'],
      [randomUUID(), 404, 'NOT_FOUND'],
      ['not-an-id', 404, 'NOT_FOUND'],
    ] as const) {
      // eslint-disable-next-line no-await-in-loop -- one refusal at a time
      const answer = await restart(admin, recordId);
      expect([answer.status, answer.body['code']]).toStrictEqual([status, code]);
    }
    expect(onboardingIn(await readBack(admin, client))?.['state']).toBe('stopped');
    expect(await restartsSaid(taskId)).toBe(0);
    expect(await restartsSaid(running)).toBe(0);
  });

  it('restart isolation: only task:write at this client restarts it; another client’s holder, another business and an agent do not', async () => {
    const { client, taskId } = await stoppedOn('Made-up Client Restart Isolation');
    for (const who of [recordOnly, clientAWriter]) {
      // eslint-disable-next-line no-await-in-loop -- one caller at a time
      const answer = await restart(who, taskId);
      expect([answer.status, answer.body['code']]).toStrictEqual([403, 'SCOPE_NOT_GRANTED']);
    }
    const [foreign, made] = [
      await restart(bravoWriter, taskId, 'bravo'),
      await restart(bravoWriter, randomUUID(), 'bravo'),
    ];
    expect(foreign.status).toBe(404);
    expect(foreign.body).toStrictEqual(made.body);
    const credential = await delegateOn(taskId, 'onboarding_restart');
    const agent = await asAgentWith(credential, 'onboarding.restart', { recordId: taskId });
    const agentCode = agent.body['code'];
    expect([agent.status, agentCode]).toStrictEqual([403, 'DELEGATION_EXCLUDES_OPERATION']);
    expect((await readBack(recordOnly, client)).body).toMatchObject({ mayRestart: false });
    expect(onboardingIn(await readBack(admin, client))?.['state']).toBe('stopped');
  });

  it('two restarts at once: one restarts it, the other is refused, and it is said once', async () => {
    const { taskId } = await stoppedOn('Made-up Client Restart Twice');
    const both = await meetAtOnboarding(taskId, 'onboarding.restart', [{}, {}]);
    expect(both.map((one) => one.status).toSorted((a, b) => a - b)).toStrictEqual([200, 409]);
    expect(await restartsSaid(taskId)).toBe(1);
  });

  // #4240: a done result and its task's completion are one act.
  const taskNow = async (taskId: string) => {
    const [row] = await controls.fixture.db.admin.execute<{
      readonly category: string | null;
      readonly stamped: boolean;
      readonly revision: string;
    }>(
      `select s.data ->> 'machine_category' as category, r.data ? 'completed_at' as stamped,
              r.revision::text as revision
         from public.records r
         left join public.records s on s.business_id = r.business_id and s.id = r.uuid_1
        where r.id = $1`,
      [taskId],
    );
    return { done: row?.category === 'completed' && row.stamped, revision: Number(row?.revision) };
  };
  const completions = async (taskId: string): Promise<number> =>
    await controls.count(
      `select count(*) as n from public.audit_events
        where subject_record_id = $1 and command = 'task.complete' and outcome = 'applied'`,
      [taskId],
    );
  const stepState = async (client: string, taskId: string): Promise<unknown> =>
    readSteps(await readBack(admin, client)).find((one) => one['taskId'] === taskId)?.['state'];

  it('a done result closes the step and completes its task once, and the history says who; a failed one completes nothing', async () => {
    const client = await newClient('Made-up Client Completed');
    const taskId = await readyAgentStep(await start(client));
    expect((await result(admin, taskId, 'failed', 'Not yet')).status).toBe(200);
    expect(await taskNow(taskId)).toMatchObject({ done: false });
    const answer = await result(admin, taskId, 'done', 'Drafted');
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    expect(await taskNow(taskId)).toMatchObject({ done: true });
    expect(await stepState(client, taskId)).toBe('done');
    expect(await completions(taskId)).toBe(1);
    const read = (await readTask(admin, taskId))['task'] as Record<string, unknown>;
    const history = read['history'] as readonly Record<string, unknown>[];
    expect(history.filter((one) => one['operation'] === 'task.complete')).toHaveLength(1);
    const bodies = commentBodies(await readTask(admin, taskId));
    expect(bodies.filter((one) => one === 'Drafted')).toEqual(['Drafted']);
  });

  it('an open approval on the task refuses a done result, and the step and the task stay unfinished', async () => {
    const client = await newClient('Made-up Client Approval Open');
    const taskId = await readyAgentStep(await start(client));
    const { revision } = await taskNow(taskId);
    const proposal = await controls.propose(taskId, revision, 'onboarding_gate_open');
    const before = await taskNow(taskId);
    const held = await result(admin, taskId, 'done', 'Too soon');
    expect([held.status, held.body['code']]).toStrictEqual([409, 'GATE_PENDING']);
    expect(await taskNow(taskId)).toStrictEqual(before);
    expect(await stepState(client, taskId)).toBe('ready');
    expect(commentBodies(await readTask(admin, taskId))).not.toContain('Too soon');
    // Once it is decided the same result is taken.
    await controls.approve(proposal);
    const taken = await result(admin, taskId, 'done', 'Now');
    expect(taken.status, JSON.stringify(taken.body)).toBe(200);
    expect(await taskNow(taskId)).toMatchObject({ done: true });
  });

  it('a task completed already is not completed again, and its step still takes its result', async () => {
    const client = await newClient('Made-up Client Completed First');
    const taskId = await readyAgentStep(await start(client));
    const { revision } = await taskNow(taskId);
    const first = await as(admin, 'task.complete', {
      recordId: taskId,
      expectedRevision: revision,
    });
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    const before = await taskNow(taskId);
    expect((await result(admin, taskId, 'done', 'Written after')).status).toBe(200);
    expect(await taskNow(taskId)).toStrictEqual(before);
    expect(await completions(taskId)).toBe(1);
    expect(await stepState(client, taskId)).toBe('done');
  });

  it('a started task that an agent holds is completed by a person’s done result, not sent to review', async () => {
    const client = await newClient('Made-up Client Agent Held');
    const taskId = await readyAgentStep(await start(client));
    const { agentActorId } = controls.fixture;
    await controls.fixture.db.admin.execute(
      `update public.records set data = jsonb_set(data, '{agent}', to_jsonb($2::text)) where id = $1`,
      [taskId, agentActorId],
    );
    const { revision } = await taskNow(taskId);
    const begun = await as(admin, 'task.start', { recordId: taskId, expectedRevision: revision });
    expect(begun.status, JSON.stringify(begun.body)).toBe(200);
    expect(await taskNow(taskId)).toMatchObject({ done: false });
    const answer = await result(admin, taskId, 'done', 'Read and confirmed');
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    expect(await taskNow(taskId)).toMatchObject({ done: true });
    expect(await stepState(client, taskId)).toBe('done');
    expect(await completions(taskId)).toBe(1);
    // The task still says which agent did the work.
    const [kept] = await controls.fixture.db.admin.execute<{ readonly agent: string | null }>(
      `select data ->> 'agent' as agent from public.records where id = $1`,
      [taskId],
    );
    expect(kept?.agent).toBe(agentActorId);
  });

  it('two done results at once complete the task once, and the other is refused', async () => {
    const taskId = await readyAgentStep(await start(await newClient('Made-up Client Done Twice')));
    const both = await meetAtOnboarding(taskId, 'onboarding.step_result', [
      { outcome: 'done', result: 'One' },
      { outcome: 'done', result: 'Two' },
    ]);
    expect(both.map((one) => one.status).toSorted((a, b) => a - b)).toStrictEqual([200, 409]);
    expect(await completions(taskId)).toBe(1);
  });

  it('done result isolation: another client’s holder and another business complete nothing, and an agent’s done result leaves its task to a person', async () => {
    const taskId = await readyAgentStep(await start(await newClient('Made-up Client Done By')));
    const before = await taskNow(taskId);
    expect((await result(clientAWriter, taskId, 'done', 'Crossing')).status).toBe(403);
    const foreign = await as(
      bravoWriter,
      'onboarding.step_result',
      { recordId: taskId, outcome: 'done', result: 'Crossing' },
      'bravo',
    );
    expect(foreign.status).toBe(404);
    expect(await taskNow(taskId)).toStrictEqual(before);
    const credential = await delegateOn(taskId, 'onboarding_done_by_agent');
    const agent = await asAgentWith(credential, 'onboarding.step_result', {
      recordId: taskId,
      outcome: 'done',
      result: 'Drafted by the agent',
    });
    expect(agent.status, JSON.stringify(agent.body)).toBe(200);
    expect(await taskNow(taskId)).toMatchObject({ done: false });
    expect(await completions(taskId)).toBe(0);
  });

  // A member whose task:write covers one client, and no task by its own id.
  const writerAt = async (client: string): Promise<Member> => {
    const { db, business } = controls.fixture;
    const member = await enrol(db.app, business, 'oneclientwriter');
    await db.app.withBusiness(business, async (tx) => {
      await grantTo(tx, member, 'write', { kind: 'party', id: client });
    });
    return member;
  };

  it('done result isolation: a writer of one client alone completes its step and its task, and never another client’s', async () => {
    const [mine, theirs] = [
      await newClient('Made-up Client Done Mine'),
      await newClient('Made-up Client Done Theirs'),
    ];
    const writer = await writerAt(mine);
    const crossed = await readyAgentStep(await start(theirs));
    const before = await taskNow(crossed);
    const refused = await result(writer, crossed, 'done', 'Crossing');
    expect([refused.status, refused.body['code']]).toStrictEqual([403, 'SCOPE_NOT_GRANTED']);
    expect(await taskNow(crossed)).toStrictEqual(before);
    expect(await stepState(theirs, crossed)).toBe('ready');
    expect(commentBodies(await readTask(admin, crossed))).not.toContain('Crossing');
    const taskId = await readyAgentStep(await start(mine));
    const answer = await result(writer, taskId, 'done', 'Mine');
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    expect(await taskNow(taskId)).toMatchObject({ done: true });
    expect(await stepState(mine, taskId)).toBe('done');
    expect(await completions(taskId)).toBe(1);
  });

  it('an unfinished subtask out of the writer’s reach refuses a done result, and the step and the task stay unfinished', async () => {
    const client = await newClient('Made-up Client Done Subtask');
    const writer = await writerAt(client);
    const taskId = await readyAgentStep(await start(client));
    const made = await as(admin, 'task.create', {
      fields: { title: 'Made-up subtask' },
      parentId: taskId,
    });
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    const subtask = String(made.body['recordId']);
    const before = [await taskNow(taskId), await taskNow(subtask)];
    const refused = await result(writer, taskId, 'done', 'Out of reach');
    expect([refused.status, refused.body['code']]).toStrictEqual([403, 'SCOPE_NOT_GRANTED']);
    expect([await taskNow(taskId), await taskNow(subtask)]).toStrictEqual(before);
    expect(await stepState(client, taskId)).toBe('ready');
    expect(commentBodies(await readTask(admin, taskId))).not.toContain('Out of reach');
    // Once the subtask is theirs to write as well, the same result is taken.
    const { db, business } = controls.fixture;
    await db.app.withBusiness(business, async (tx) => {
      await grantTo(tx, writer, 'write', { kind: 'record', id: subtask });
    });
    const taken = await result(writer, taskId, 'done', 'In reach');
    expect(taken.status, JSON.stringify(taken.body)).toBe(200);
    expect(await taskNow(taskId)).toMatchObject({ done: true });
    expect(await stepState(client, taskId)).toBe('done');
  });

  it('the read is audited under its client, and changes nothing', async () => {
    const before = [await tableRows('onboardings'), await tableRows('onboarding_steps')];
    await readBack(admin, clientA);
    const events = await controls.fixture.db.admin.execute<{ readonly outcome: string }>(
      `select outcome from public.audit_events
        where actor_id = $1 and command = 'onboarding.read' and subject_record_id = $2`,
      [admin.actorId, clientA],
    );
    expect(events.length).toBeGreaterThan(0);
    expect([await tableRows('onboardings'), await tableRows('onboarding_steps')]).toStrictEqual(
      before,
    );
  });

  it('C41-A two starts at once for one client: one lays it out, the other is refused, nothing doubles', async () => {
    const fresh = await newClient('Made-up Client K');
    const both = await Promise.all([start(fresh), start(fresh)]);
    expect(both.map((one) => one.status).toSorted()).toStrictEqual([200, 409]);
    expect(
      await controls.count('select count(*) as n from public.onboardings where client_id = $1', [
        fresh,
      ]),
    ).toBe(1);
    expect(
      await controls.count(
        `select count(*) as n from public.records where uuid_7 = $1 and deleted_at is null`,
        [fresh],
      ),
    ).toBe(ONBOARDING_TEMPLATES['standard']?.steps.length);
  });

  it('C41-A isolation: a step whose task moved to another client takes no result from either side', async () => {
    const taskId = await readyStep(startedA);
    await controls.fixture.db.admin.execute(
      `update public.records set data = jsonb_set(data, '{client}', to_jsonb($2::text))
        where id = $1`,
      [taskId, clientB],
    );
    const byA = await result(clientAWriter, taskId, 'done', 'moved away');
    expect(byA.status).toBe(403);
    expect(byA.body['code']).toBe('SCOPE_NOT_GRANTED');
    const byAdmin = await result(admin, taskId, 'done', 'moved away');
    expect(byAdmin.status).toBe(404);
    expect(byAdmin.body['code']).toBe('NOT_FOUND');
    expect(JSON.stringify([byA.body, byAdmin.body])).not.toContain(RECORD_CANARY);
  });

  it('C41-A trash: the purge keeps a trashed step task, which its step names, and purges the rest', async () => {
    const steps = stepsOf(await start(await newClient('Made-up Client Trashed')));
    const stepTask = String(steps[0]?.taskId);
    const plain = await controls.createTask('a plain task trashed beside the step');
    const revisions = await controls.fixture.db.admin.execute<{
      readonly id: string;
      readonly revision: string;
      readonly type: string;
    }>(
      `select id, revision::text as revision, record_type_id as type
         from public.records where id = any($1::uuid[])`,
      [[stepTask, plain.id]],
    );
    for (const row of revisions) {
      // eslint-disable-next-line no-await-in-loop -- one trash per task
      const trashed = await as(admin, 'task.trash', {
        recordId: row.id,
        expectedRevision: Number(row.revision),
      });
      expect(trashed.status, JSON.stringify(trashed.body)).toBe(200);
    }
    const { db, business } = controls.fixture;
    const purged = await db.app.withBusiness(
      business,
      async (tx) =>
        await purgeTrashedRecords(tx, {
          recordTypeId: String(revisions[0]?.type),
          trashedBefore: new Date(Date.now() + 60_000),
        }),
    );
    expect(purged).toMatchObject({ recordIds: [plain.id], retainedIds: [stepTask] });
    expect(await tableRows('onboarding_steps')).toBeGreaterThan(0);
  });
});
