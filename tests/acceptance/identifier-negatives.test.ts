// SPDX-License-Identifier: AGPL-3.0-only
//
// Ledger rows I03 and I04 over every identifier-bearing operand, not only the
// task record the matrix's (c) and (d) cells swap. Each cell sends one operand
// in up to three forms (real in bravo, fabricated, and in alpha but outside
// the caller's reach) through the real HTTP boundary, and asks of each answer:
// the contract's code (minimum contract 8.2 case 1); the same status and the
// same body bytes across the forms, with nothing normalised away, not even the
// identifier the caller sent (case 2, root ruling 2); one refused audit row
// in alpha and none in bravo, digest only (case 1, I13); and both businesses'
// tenant tables unchanged (T1).
//
// The third form needs a caller whose reach stops short of its business:
// `rhea`, whose grants name one record, and the agent, whose delegation names
// one task. Another agent's lease is `DELEGATION_OUT_OF_PURPOSE` by design
// (`authority/delegations.ts:323-372` reads the purpose first), so that form is
// asserted on its own code. The last case is the target-free operations, for
// the SC2 reading TRANSACTION-CONTRACT line 113 proposes.

import { C80_REQUEST, seedLiveCorrection } from './c80-bodies.ts';
import { LANDING, seedAskedRevision, seedForeignPicture, seedForeignReview } from './c35-bodies.ts';
import { seedForeignAsset, UPLOAD } from './media-bodies.ts';
import { seedForeignChangeRequest } from './c57-bodies.ts';
import { seedForeignDocs } from './docs-recipes.ts';
import { FORM_CELLS, seedForeignForm } from './form-recipes.ts';
import { seedForeignTag, freshClientTag } from './tag-recipes.ts';
import { ABOUT, PAGE } from '../site/c80-sites.ts';
import { reviewRun } from './review-run-recipe.ts';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CommandName } from '../../packages/core-wire/src/surface.ts';
import { READS } from '../../packages/core-wire/src/surface.ts';
import { grantTo, type Member } from '../commands/fixture.ts';
import { GATE_ITEMS } from '../../packages/core-commands/src/index.ts';
import { gateEvidence, gateRecordBody } from './role-case-gate-bodies.ts';
import { ACCEPTED_PLAN, PROPOSAL, childProbe } from './role-case-bodies.ts';
import { CASE, TARGET_FREE } from './cd-alternatives.ts';
import { siteBody } from './role-case-access-bodies.ts';
import { enrolAgent } from './cast.ts';
import { PACK_PROBE } from '../records/questionnaire-pack-made-up.ts';
import {
  MARK_READY_PROBE,
  REVIEW_PROBES,
  type ReviewName,
} from '../records/questionnaire-review-made-up.ts';
import { foreignConversation } from './foreign-conversation.ts';
import { teamTimersCaller } from './team-timers-caller.ts';
import { serverUrl, type AgentIdentity, type Caller } from './world.ts';
import {
  createIdentWorld,
  type IdentWorld,
  type Picked,
  type RawAnswer,
} from './ident-audit-cases.ts';
import { auditMark, auditSince, domainState, expectAudited } from './ident-audit-rows.ts';

type Body = Readonly<Record<string, unknown>>;

/** Who presents the operand: a person, or an agent with or without its credential. */
type Presenter =
  | { readonly kind: 'person'; readonly caller: Caller }
  | { readonly kind: 'agent'; readonly identity: AgentIdentity; readonly credential?: string };

interface Cell {
  readonly op: CommandName;
  readonly operand: string;
  readonly by: Presenter;
  readonly code: string;
  readonly forms: Readonly<Record<string, Body>>;
  /** A form whose answer is its own code rather than the shared one. */
  readonly apart?: Readonly<Record<string, string>>;
}

const NOBODY = 'text nobody should find in an audit row';
/** A person who is nobody's contact: the link writes name it beside a client. */
const NOBODY_HERE = randomUUID();
/** A tag no business has: the task is what these cells compare. */
const TAG = randomUUID();

/** A time command's body on a task, or on an entry (MP-4-6). */
const onTask = (extra: Body) => (taskId: string) => ({ taskId, ...extra });
const onEntry = (extra: Body) => (entryId: string) => ({ entryId, ...extra });

/** An AW-05 answer's body: the task, the run on it and an ask, and a top-up's amount. */
const runOf = (recordId: string, runId: string, op: CommandName): Body =>
  op === 'run.top_up'
    ? { recordId, runId, askId: randomUUID(), amountMinor: 100, currency: 'AUD' }
    : op === 'run.revise_state'
      ? { recordId, runId, expectedVersion: 0, knowledge: [NOBODY], unknowns: [] }
      : { recordId, runId, askId: randomUUID() };

/** An onboarding start and a step result (C41-A), aimed abroad. */
const START = (clientId: string): Body => ({ clientId, templateKey: 'standard' });
const STEP = (recordId: string): Body => ({ recordId, outcome: 'done', result: 'aimed abroad' });

/** An operand in its foreign and fabricated forms. */
/** A contact id no business holds: a client login's invite sends one beside the client named. */
const NO_CONTACT = randomUUID();

const pair = (
  operand: string,
  foreignId: string,
  body: (id: string) => Body,
): { operand: string; forms: Readonly<Record<string, Body>> } => ({
  operand,
  forms: { foreign: body(foreignId), fabricated: body(randomUUID()) },
});

/** #2644: bravo's client named in an alpha contact add, and in each link write. */
const contactCells = (client: string): [CommandName, ReturnType<typeof pair>][] => [
  [
    'record.create',
    pair('clientRecordId', client, (clientRecordId) => ({
      type: 'person',
      clientRecordId,
      fields: { name: 'A contact never made' },
    })),
  ],
  ...(['record.link', 'record.unlink', 'record.set_main_contact'] as const).map(
    (op): [CommandName, ReturnType<typeof pair>] => [
      op,
      pair('recordId', client, (recordId) => ({ recordId, contactRecordId: NOBODY_HERE })),
    ],
  ),
];

/** MP-14-10a's four: bravo's mandate, class and client named in an alpha change. */
function mandateCells(f: IdentWorld['foreign']): [CommandName, ReturnType<typeof pair>][] {
  const ceiling = { amountMinor: 100, currency: 'AUD' };
  const expiresAt = new Date(Date.now() + 86_400_000).toISOString();
  return [
    ['mandate.revoke', pair('mandateId', f.mandateId, (mandateId) => ({ mandateId }))],
    [
      'graduation.promote',
      pair('classId', f.classId, (classId) => ({ classId, ceiling, expiresAt })),
    ],
    ['graduation.demote', pair('classId', f.classId, (classId) => ({ classId }))],
    [
      'mandate.file',
      pair('clientId', f.clientId, (clientId) => ({
        clientId,
        draftId: randomUUID(),
        classes: ['social.post'],
        ceiling,
        expiresAt,
        label: 'identifier negatives',
      })),
    ],
  ];
}

/** C33's three identifier cells: a foreign version, activation and definition; then C52-A's. */
function automationCells(f: IdentWorld['foreign']): [CommandName, ReturnType<typeof pair>][] {
  const manual = { mode: 'manual', enabled: false } as const;
  const release = {
    contentDigest: 'e'.repeat(64),
    contentSize: 1,
    inputs: [],
    operations: [],
    modes: ['manual'],
  } as const;
  const { automation } = f;
  return [
    [
      'activation.change',
      pair('versionId', automation.versionId, (id) => ({ versionId: id, ...manual })),
    ],
    [
      'activation.change',
      pair('activationId', automation.activationId, (id) => ({
        activationId: id,
        versionId: f.alphaVersionId,
        ...manual,
        expectedRevision: 1,
      })),
    ],
    [
      'definition.release',
      pair('definitionId', automation.definitionId, (id) => ({ definitionId: id, ...release })),
    ],
    ...approvalCells(f),
  ];
}

/** An activation named at revision 1, as the seeded ones are. */
const atFirst = (activationId: string): Body => ({ activationId, expectedRevision: 1 });

/** C52-A's identifier cells: a foreign activation, version and approval. */
function approvalCells(f: IdentWorld['foreign']): [CommandName, ReturnType<typeof pair>][] {
  const at = atFirst;
  const { automation } = f;
  return [
    [
      'activation.adopt',
      pair('activationId', automation.activationId, (id) => ({
        ...at(id),
        versionId: f.alphaVersionId,
      })),
    ],
    [
      'activation.adopt',
      pair('versionId', automation.versionId, (id) => ({
        ...at(f.alphaActivationId),
        versionId: id,
      })),
    ],
    ['activation.roll_back', pair('activationId', automation.activationId, at)],
    ['activation.turn_off', pair('activationId', automation.activationId, at)],
    ['approval.revoke', pair('approvalId', automation.approvalId, (id) => ({ approvalId: id }))],
  ];
}

/** Every gate item recorded in alpha, the operator, so the mode may move to real (S0-5). */
async function gateReady(w: IdentWorld, caller: Caller): Promise<void> {
  const links = await gateEvidence(w.h.world.db, w.h.world.alpha, caller);
  for (const item of GATE_ITEMS) {
    const body = gateRecordBody(item, links);
    // eslint-disable-next-line no-await-in-loop
    const answer = await w.person(caller, 'operations.record_gate_item', body);
    expect(['ok', 'GATE_ITEM_ALREADY_RECORDED'], item).toContain(answer.code);
  }
}

/**
 * The breach drill's body made real in alpha (C81): a runbook the drill can
 * fill, published, and an incident to draft for; the recipients are the listed body's.
 */
async function drillReady(w: IdentWorld, caller: Caller, listed: Body): Promise<Body> {
  const runbook = [
    '## Template: notice to affected people',
    '> Subject: A made-up notice',
    '> Dear `<name>`, on `<date>`: `<plain description>`; `<kinds>`; `<containment>`; `<steps>`.',
  ].join('\n');
  const drafted = await w.person(caller, 'legal.draft_version', {
    operationId: randomUUID(),
    document: 'breach-runbook',
    version: '77.1',
    body: runbook,
  });
  const detail = drafted.body['detail'] as Record<string, unknown>;
  for (const [name, body] of [
    ['legal.approve_version', { versionId: detail['versionId'], digest: detail['digest'] }],
    ['legal.publish_version', { versionId: detail['versionId'] }],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop
    const done = await w.person(caller, name, { operationId: randomUUID(), ...body });
    expect(done.code, name).toBe('ok');
  }
  const recorded = await w.person(caller, 'privacy.record_incident', {
    operationId: randomUUID(),
    whatHappened: 'A made-up incident to drill.',
    foundAt: new Date(Date.now() - 60_000).toISOString(),
    foundBy: 'The probe',
    affected: 'Nobody; it is made up.',
    informationKinds: ['other'],
  });
  expect(recorded.code, 'the drill incident').toBe('ok');
  return {
    ...listed,
    incidentId: (recorded.body['detail'] as Record<string, unknown>)['incidentId'],
  };
}

const actorOf = (by: Presenter): string =>
  by.kind === 'person' ? (by.caller.actorId as string) : by.identity.actorId;

/** `refuses` below, as the module-level cases are handed it. */
type Refuses = (
  op: CommandName,
  operand: string,
  by: Presenter,
  code: string,
  forms: Readonly<Record<string, Body>>,
  apart?: Readonly<Record<string, string>>,
) => Promise<void>;

/** The agent case's lease-bearing operations, each with the rest of its body. */
const byLease = (agentActorId: string): readonly [CommandName, Body][] => [
  ['task.heartbeat', {}],
  ['task.dispatch', {}],
  // The attempt token is one no form holds, so the lease is what is compared.
  ['task.observe', { attemptId: randomUUID() }],
  ['task.check', { name: NOBODY, outcome: 'passed' }],
  ['task.handback', { outcome: 'completed', report: { wrote: NOBODY } }],
  ['run.delegate_child', childProbe(agentActorId)],
  // A code it may end on, so the lease is what is compared (#1623 R1).
  ['run.end', { endCode: 'TOOL_REFUSED' }],
  // C35's claim, land and carry: the lease is compared, the revision one no form reaches.
  ['review.capture_claim', { revisionId: randomUUID() }],
  ['review.capture_land', { revisionId: randomUUID(), ...LANDING }],
  ['review.carry_pins', { revisionId: randomUUID() }],
];

/** C35's claim and land under the agent's own lease, `own`. */
async function capturesUnderOwnLease(
  w: IdentWorld,
  refuses: Refuses,
  agent: Presenter,
  own: Picked,
): Promise<void> {
  const f = w.foreign;
  // Under the agent's own lease, a revision of bravo's and a fabricated one answer alike;
  // a revision asked on the agent's own task is the control the claim reaches.
  const { revisionId } = await seedForeignReview(
    w.h.world.db.admin,
    w.h.world.bravo,
    f.task.id,
    f.admin,
  );
  const held = { leaseId: own.leaseId, fence: own.fence };
  for (const [op, extra] of [
    ['review.capture_claim', {}],
    ['review.capture_land', LANDING],
    ['review.carry_pins', {}],
  ] as const) {
    // eslint-disable-next-line no-await-in-loop
    await refuses(op, 'revisionId', agent, 'NOT_FOUND', {
      foreign: { ...held, revisionId, ...extra },
      fabricated: { ...held, revisionId: randomUUID(), ...extra },
    });
  }
  const asked = await seedAskedRevision(
    w.h.world.db.admin,
    w.h.world.alpha,
    own.taskId,
    w.h.world.ada,
  );
  const claimed = await w.agent(
    w.h.world.agent,
    'review.capture_claim',
    { operationId: randomUUID(), ...held, revisionId: asked },
    own.credential,
  );
  expect(claimed.code, 'the claim under the agent’s own lease').toBe('ok');
}

describe.skipIf(serverUrl === undefined)('identifier negatives (I03, I04)', () => {
  let w: IdentWorld;
  let alpha: string;
  let bravo: string;
  let ada: Presenter;

  beforeAll(async () => {
    w = await createIdentWorld('ident_negatives');
    // MP-6-2's revision and C80's decision read ask run:write, which the cast's
    // admin holds on no run; on the whole business, so a foreign task or
    // correction is judged by the handler.
    await w.h.world.db.app.withBusiness(w.h.world.alpha, async (tx) => {
      await grantTo(tx, w.h.world.ada as Member, 'write', undefined, false, 'run');
    });
    alpha = w.h.world.alpha;
    bravo = w.h.world.bravo;
    ada = { kind: 'person', caller: w.h.world.ada };
  }, 180_000);
  afterAll(async () => {
    await w?.close();
  });

  async function send(by: Presenter, op: CommandName, body: Body): Promise<RawAnswer> {
    return by.kind === 'person'
      ? await w.person(by.caller, op, body)
      : await w.agent(by.identity, op, body, by.credential);
  }

  /** One cell: every form refused alike, audited at home, and nothing moved. */
  async function probe(cell: Cell): Promise<void> {
    const seen: { form: string; answer: RawAnswer }[] = [];
    for (const [form, shape] of Object.entries(cell.forms)) {
      const label = `${cell.op} ${cell.operand} ${form}`;
      const body = { operationId: randomUUID(), ...shape };
      /* eslint-disable no-await-in-loop -- each form against its own before and after */
      const before = await domainState(w.h, [alpha, bravo]);
      const mark = await auditMark(w.h);
      const answer = await send(cell.by, cell.op, body);
      const rows = await auditSince(w.h, mark);
      const after = await domainState(w.h, [alpha, bravo]);
      /* eslint-enable no-await-in-loop */
      const code = cell.apart?.[form] ?? cell.code;
      expect(answer.code, `${label}: ${JSON.stringify(answer.body)}`).toBe(code);
      expect(after, `${label}: durable state`).toStrictEqual(before);
      expectAudited(label, rows, {
        businessId: alpha,
        actorId: actorOf(cell.by),
        command: cell.op,
        // A person's read records no operation (`reads/dispatch.ts:83`); the
        // agent envelope records the identity of every call it settles.
        operationId: READS.includes(cell.op) && cell.by.kind === 'person' ? null : body.operationId,
        outcome: 'refused',
        refusalCode: code,
        body,
      });
      if (cell.apart?.[form] === undefined) seen.push({ form, answer });
    }
    const [first, ...rest] = seen;
    for (const other of rest) {
      const label = `${cell.op} ${cell.operand}: ${first?.form} against ${other.form}`;
      expect.soft(other.answer.status, label).toBe(first?.answer.status);
      // Raw bytes: a differing echoed id or reason fragment is a difference.
      expect.soft(other.answer.text, label).toBe(first?.answer.text);
    }
  }

  /** `probe`, spelled positionally for the table-shaped cases. */
  async function refuses(
    op: CommandName,
    operand: string,
    by: Presenter,
    code: string,
    forms: Readonly<Record<string, Body>>,
    apart?: Readonly<Record<string, string>>,
  ): Promise<void> {
    await probe({ op, operand, by, code, forms, ...(apart === undefined ? {} : { apart }) });
  }

  /** A fresh alpha task, with a body writing against its current revision. */
  async function onFresh(extra: Body): Promise<Body> {
    const task = await w.h.freshTask('a task an operand is probed on');
    return { recordId: task.id, expectedRevision: task.revision, ...extra };
  }

  it('refuses a foreign and a fabricated task record alike, and audits at home', async () => {
    // Re-run from the matrix's (c) and (d) for what those do not assert: the
    // audit row, where it lands, the digest and the durable state.
    const targeted: readonly [CommandName, Body][] = [
      ['task.update', { fields: { title: NOBODY } }],
      ['task.complete', {}],
      ['task.reopen', { reason: NOBODY }],
      ['task.comment', { body: NOBODY, audience: 'internal' }],
      ['task.propose', { ...PROPOSAL, payload: { instruction: NOBODY } }],
      ['task.start', {}],
      ['task.assign', { fields: { assignee: w.h.world.mia.personId } }],
      ['task.triage', { fields: { intake_state: 'accepted' } }],
      ['task.set_stage', { fields: { stage: 'drafting' } }],
      ['task.set_party', { fields: { client: randomUUID() } }],
      ['task.set_audience', { fields: { client_visible: true } }],
      ['task.reparent', { parentId: null }],
      ['task.move', { board: null, boardSection: null }],
      ['task.rank', { afterId: w.h.alphaTask.id }],
      ['task.trash', {}],
    ];
    for (const [op, extra] of targeted) {
      // eslint-disable-next-line no-await-in-loop
      await refuses(op, 'recordId', ada, 'NOT_FOUND', {
        foreign: { recordId: w.foreign.task.id, expectedRevision: 1, ...extra },
        fabricated: { recordId: randomUUID(), expectedRevision: 1, ...extra },
      });
    }
    await refuses('task.read', 'recordId', ada, 'NOT_FOUND', {
      foreign: { recordId: w.foreign.task.id },
      fabricated: { recordId: randomUUID() },
    });
  }, 300_000);

  it('refuses rhea alike on a foreign, a fabricated and an unreached alpha record', async () => {
    // The scope check (`prepare.ts` `prepareCommand`'s `checkAuthority`) answers before any lookup could
    // tell the three apart. Her own record is the control, afterwards.
    const rhea: Presenter = { kind: 'person', caller: w.rhea };
    const unreached = await w.h.freshTask('an alpha task outside her grant');
    const forms = (extra: Body): Readonly<Record<string, Body>> => ({
      foreign: { recordId: w.foreign.task.id, expectedRevision: 1, ...extra },
      fabricated: { recordId: randomUUID(), expectedRevision: 1, ...extra },
      'same business': { recordId: unreached.id, expectedRevision: unreached.revision, ...extra },
    });
    const byAction: readonly [CommandName, Body][] = [
      ['task.update', { fields: { title: NOBODY } }],
      ['task.comment', { body: NOBODY, audience: 'internal' }],
      ['task.assign', { fields: { assignee: w.h.world.mia.personId } }],
      ['task.set_audience', { fields: { client_visible: true } }],
      ['task.trash', {}],
    ];
    for (const [op, extra] of byAction) {
      // eslint-disable-next-line no-await-in-loop
      await refuses(op, 'recordId', rhea, 'SCOPE_NOT_GRANTED', forms(extra));
    }
    await refuses('task.read', 'recordId', rhea, 'SCOPE_NOT_GRANTED', {
      foreign: { recordId: w.foreign.task.id },
      fabricated: { recordId: randomUUID() },
      'same business': { recordId: unreached.id },
    });

    const read = await w.person(w.rhea, 'task.read', { recordId: w.rheaTask.id });
    expect(read.code).toBe('ok');
    const edited = await w.person(w.rhea, 'task.update', {
      recordId: w.rheaTask.id,
      expectedRevision: w.rheaTask.revision,
      fields: { title: 'rhea edits her own task' },
    });
    expect(edited.code).toBe('ok');
    const commented = await w.person(w.rhea, 'task.comment', {
      recordId: w.rheaTask.id,
      expectedRevision: Number(edited.body['revision']),
      body: 'rhea comments on her own task',
      audience: 'internal',
    });
    expect(commented.code).toBe('ok');
  }, 300_000);

  it('refuses foreign and fabricated secondary identifiers alike', async () => {
    const task = w.foreign.task.id;
    const person = w.foreign.admin.personId as string;
    const cells: readonly [CommandName, string, string, (id: string) => Body][] = [
      ['task.move', 'board', task, (id) => ({ board: id, boardSection: null })],
      ['task.rank', 'afterId', task, (id) => ({ afterId: id })],
      ['task.rank', 'beforeId', task, (id) => ({ beforeId: id })],
      ['task.reparent', 'parentId', task, (id) => ({ parentId: id })],
      ['task.assign', 'assignee', person, (id) => ({ fields: { assignee: id } })],
    ];
    for (const [op, operand, foreignId, shape] of cells) {
      /* eslint-disable no-await-in-loop -- a fresh target per form */
      const forms = {
        foreign: await onFresh(shape(foreignId)),
        fabricated: await onFresh(shape(randomUUID())),
      };
      await refuses(op, operand, ada, 'NOT_FOUND', forms);
      /* eslint-enable no-await-in-loop */
    }
  }, 300_000);

  const PRIVACY_OFF = { modelEgress: false, providers: [], handlesHealth: false };
  /** #2643: a well-formed Xero ContactID to paste. */
  const PASTE = { sourceSystem: 'xero', sourceId: '3f2504e0-4f89-41d3-9a0c-0305e82c3301' };

  /** C32: a person and a client of bravo's, each named in an alpha grant. */
  const accessGrantCells = (
    person: string,
    client: string,
  ): [CommandName, ReturnType<typeof pair>][] => {
    const key = { collection: 'task', action: 'read' };
    const own = w.h.world.ada.personId;
    return [
      ['access.grant', pair('holderId', person, (holderId) => ({ holderId, ...key }))],
      [
        'access.grant',
        pair('clientId', client, (clientId) => ({ holderId: own, clientId, ...key })),
      ],
      // #2559: bravo's person named in an alpha Give staff access.
      [
        'access.grant_preset',
        pair('holderId', person, (holderId) => ({ holderId, preset: 'staff' })),
      ],
      // C58: bravo's person named in an alpha ending.
      ['access.end', pair('holderId', person, (holderId) => ({ holderId }))],
      // C59: bravo's person named in an alpha authenticator reset.
      ['access.reset_factor', pair('holderId', person, (holderId) => ({ holderId }))],
      // C60: bravo's client named in an alpha privacy change.
      [
        'client.set_privacy',
        pair('clientId', client, (clientId) => ({ clientId, ...PRIVACY_OFF, noAgentEdits: true })),
      ],
      // #2316: bravo's client named in an alpha site binding.
      ['client.bind_site', pair('clientId', client, (clientId) => ({ clientId, ...siteBody() }))],
      // #2209: bravo's client named in an alpha archive and unarchive.
      ['client.archive', pair('clientId', client, (clientId) => ({ clientId }))],
      ['client.unarchive', pair('clientId', client, (clientId) => ({ clientId }))],
      // #2642: bravo's client record read, and its facts changed, from alpha.
      ['record.get', pair('recordId', client, (recordId) => ({ recordId }))],
      // #3342: bravo's client's enquiries read from alpha.
      ['enquiry.list', pair('clientId', client, (clientId) => ({ clientId }))],
      [
        'record.update',
        pair('recordId', client, (recordId) => ({
          recordId,
          expectedRevision: 1,
          fields: { tier: 'G' },
        })),
      ],
      // #2643: bravo's client record named in an alpha Xero contact paste.
      ['record.set_external_id', pair('recordId', client, (recordId) => ({ recordId, ...PASTE }))],
    ];
  };

  it(
    CASE.control,
    async () => {
      const own = await w.propose('a lineage of alpha’s own');
      const f = w.foreign;
      const lineage = (recordId: string, lineageId: string, op: CommandName): Body =>
        op === 'task.cancel' ? { recordId, lineageId, reason: NOBODY } : { recordId, lineageId };
      const cells: [CommandName, ReturnType<typeof pair>][] = [];
      for (const op of ['task.cancel', 'task.restart'] as const) {
        cells.push(
          [op, pair('lineageId', f.proposal.lineageId, (id) => lineage(own.task.id, id, op))],
          [op, pair('recordId', f.proposal.task.id, (id) => lineage(id, own.lineageId, op))],
        );
      }
      cells.push(
        ['task.restore', pair('batchId', f.batchId, (batchId) => ({ batchId }))],
        ['grant.revoke', pair('grantId', f.grantId, (grantId) => ({ grantId }))],
        ['secret.clear', pair('secretId', f.secretId, (secretId) => ({ secretId }))],
        ['agent.rename', pair('agentId', f.agentId, (agentId) => ({ agentId, name: NOBODY }))],
        [
          'connector.repair',
          pair('connectionId', f.connectionId, (connectionId) => ({ connectionId })),
        ],
        ...mandateCells(f),
        [
          'delegation.revoke',
          pair('delegationId', f.picked.delegationId, (delegationId) => ({ delegationId })),
        ],
        ['task.receipt', pair('attemptId', f.picked.attemptId, (attemptId) => ({ attemptId }))],
        [
          'budget.top_up',
          pair('recordId', f.proposal.task.id, (recordId) => ({
            recordId,
            amountMinor: 100,
            fromMaximumMinor: 0,
          })),
        ],
        [
          'budget.record_outcome',
          pair('attemptId', f.picked.attemptId, (attemptId) => ({
            recordId: f.proposal.task.id,
            attemptId,
            outcome: 'happened',
          })),
        ],
        [
          'budget.write_off',
          pair('attemptId', f.picked.attemptId, (attemptId) => ({
            recordId: f.proposal.task.id,
            attemptId,
            amountMinor: 0,
            reason: 'identifier negatives',
          })),
        ],
        [
          'legal.approve_version',
          pair('versionId', f.legalVersionId, (versionId) => ({
            versionId,
            digest: '0'.repeat(64),
          })),
        ],
        [
          'legal.publish_version',
          pair('versionId', f.legalVersionId, (versionId) => ({ versionId })),
        ],
        [
          'credential.revoke',
          pair('credentialId', f.credentialId, (credentialId) => ({ credentialId })),
        ],
        ['access.revoke', pair('grantId', f.grantId, (grantId) => ({ grantId }))],
        ...accessGrantCells(f.admin.personId as string, f.clientId),
        // An onboarding start on bravo's client and a result on bravo's step (C41-A).
        ['onboarding.start', pair('clientId', f.clientId, (id) => START(id))],
        ['onboarding.step_result', pair('recordId', f.stepTaskId, (id) => STEP(id))],
        ['onboarding.restart', pair('recordId', f.stepTaskId, (recordId) => ({ recordId }))],
        ['onboarding.read', pair('clientId', f.clientId, (clientId) => ({ clientId }))],
        // #2715: bravo's client named in an alpha brand voice answer and read.
        [
          'questionnaire.answer',
          pair('clientId', f.clientId, (clientId) => ({
            clientId,
            version: 'voice-2026-10-22-v5',
            questionCode: 'q_9b3091711feb',
            value: { main: 'An answer never saved', followup: '', note: '' },
          })),
        ],
        ['client.ai_permission', pair('clientId', f.clientId, (clientId) => ({ clientId }))],
        [
          'client.set_ai_permission',
          pair('clientId', f.clientId, (clientId) => ({ clientId, enabled: false })),
        ],
        ['questionnaire.get', pair('clientId', f.clientId, (clientId) => ({ clientId }))],
        ['questionnaire.handoff', pair('clientId', f.clientId, (clientId) => ({ clientId }))],
        // Bravo's client named in an alpha brand voice submit.
        ['questionnaire.submit', pair('clientId', f.clientId, (clientId) => ({ clientId }))],
        // Bravo's client named in an alpha brand voice upgrade.
        [
          'questionnaire.upgrade',
          pair('clientId', f.clientId, (clientId) => ({
            clientId,
            toVersion: 'voice-2026-10-22-v5',
          })),
        ],
        // Bravo's client named in an alpha voice pack.
        ['voice_pack.feedback', pair('clientId', f.clientId, (clientId) => ({ clientId }))],
        [
          'voice_pack.portrait',
          pair('clientId', f.clientId, (clientId) => ({
            ...MARK_READY_PROBE,
            clientId,
            portrait: 'A probe',
          })),
        ],
        [
          'voice_pack.mark_ready',
          pair('clientId', f.clientId, (clientId) => ({ ...MARK_READY_PROBE, clientId })),
        ],
        ['voice_pack.get', pair('clientId', f.clientId, (clientId) => ({ clientId }))],
        [
          'voice_pack.publish',
          pair('clientId', f.clientId, (clientId) => ({ clientId, ...PACK_PROBE })),
        ],
        // Bravo's client named in an alpha review of a voice pack.
        ...(Object.keys(REVIEW_PROBES) as ReviewName[]).map(
          (name): [CommandName, ReturnType<typeof pair>] => [
            name,
            pair('clientId', f.clientId, (clientId) => ({ ...REVIEW_PROBES[name], clientId })),
          ],
        ),
        // Bravo's client named in an alpha client login's invite, resend, revoke and read.
        [
          'client_login.invite',
          pair('clientId', f.clientId, (clientId) => ({ clientId, contactRecordId: NO_CONTACT })),
        ],
        ['client_login.resend', pair('clientId', f.clientId, (clientId) => ({ clientId }))],
        ['client_login.revoke', pair('clientId', f.clientId, (clientId) => ({ clientId }))],
        ['client_login.get', pair('clientId', f.clientId, (clientId) => ({ clientId }))],
        // Bravo's client named in an alpha copy of the voice app's answers.
        [
          'questionnaire.import',
          pair('clientId', f.clientId, (clientId) => ({
            clientId,
            spaceCode: 'space-probe',
            version: 'voice-2026-10-22-v5',
            answers: { q_9b3091711feb: { main: 'A copy never made', followup: '', note: '' } },
            submittedAt: null,
            referenceCount: 0,
            apply: true,
          })),
        ],
        ...automationCells(f),
      );
      // AW-05's answers name the task and the run on it. Bravo's run is the
      // one its pickup claimed; alpha's task is named beside it, and then
      // bravo's task beside it.
      const [bravoRun] = await w.h.world.db.admin.execute<{ readonly run_id: string }>(
        'select run_id from public.reservations where id = $1',
        [f.picked.reservationId],
      );
      for (const op of ['run.top_up', 'run.end_at_budget_stop', 'run.revise_state'] as const) {
        cells.push(
          [op, pair('runId', String(bravoRun?.run_id), (id) => runOf(own.task.id, id, op))],
          [
            op,
            pair('recordId', f.proposal.task.id, (id) => runOf(id, String(bravoRun?.run_id), op)),
          ],
        );
      }
      for (const [op, { operand, forms }] of cells) {
        // eslint-disable-next-line no-await-in-loop
        await refuses(op, operand, ada, 'NOT_FOUND', forms);
      }
      // #2644: no client of alpha's is NOT_FOUND to an add; to a link write, the person named
      // is no contact of a client by that id, foreign or fabricated alike.
      for (const [op, { operand, forms }] of contactCells(f.clientId)) {
        const code = op === 'record.create' ? 'NOT_FOUND' : 'CONTACT_NOT_OF_THIS_CLIENT';
        // eslint-disable-next-line no-await-in-loop
        await refuses(op, operand, ada, code, forms);
      }
    },
    300_000,
  );

  it(
    CASE.conversation,
    async () => {
      // AW-03: another business's conversation and a made-up id are one answer.
      const foreign = await foreignConversation(w.h.world.db.admin, bravo);
      const cells: readonly [CommandName, Body][] = [
        ['conversation.read', {}],
        ['conversation.allowance', {}],
        ['conversation.message', { body: NOBODY }],
        ['conversation.rename', { title: NOBODY }],
        ['conversation.set_scope', { page: null }],
        ['conversation.models', {}],
        ['conversation.set_model', { model: null }],
        ['conversation.archive', {}],
        ['conversation.unarchive', {}],
      ];
      for (const [op, extra] of cells) {
        // eslint-disable-next-line no-await-in-loop -- each operation against its own before and after
        await refuses(op, 'conversationId', ada, 'NOT_FOUND', {
          foreign: { conversationId: foreign, ...extra },
          fabricated: { conversationId: randomUUID(), ...extra },
        });
      }
    },
    120_000,
  );

  it(
    CASE.time,
    async () => {
      // MP-4-6: a task names what is timed and an entry what is noted or
      // deleted. Bravo's are foreign; each answers as a fabricated one does.
      const f = w.foreign;
      const cells: [CommandName, ReturnType<typeof pair>][] = [
        ['time.start', pair('taskId', f.task.id, onTask({}))],
        ['time.stop', pair('taskId', f.task.id, onTask({}))],
        ['time.log', pair('taskId', f.task.id, onTask({ duration: '5', note: NOBODY }))],
        ['time.set_note', pair('entryId', f.entryId, onEntry({ note: NOBODY }))],
        ['time.delete', pair('entryId', f.entryId, onEntry({}))],
      ];
      for (const [op, { operand, forms }] of cells) {
        // eslint-disable-next-line no-await-in-loop
        await refuses(op, operand, ada, 'NOT_FOUND', forms);
      }
    },
    120_000,
  );

  it(
    CASE.tag,
    async () => {
      // MP-4-11: the task names what is tagged. Bravo's is foreign; each
      // answers as a fabricated one does, whatever the tag.
      const onTag = (recordId: string) => ({ recordId, tagId: TAG });
      for (const op of ['task.add_tag', 'task.remove_tag'] as const) {
        const { operand, forms } = pair('recordId', w.foreign.task.id, onTag);
        // eslint-disable-next-line no-await-in-loop
        await refuses(op, operand, ada, 'NOT_FOUND', forms);
      }
      // #2209: bravo's tag named in an alpha archive and unarchive.
      const foreignTag = await seedForeignTag(w.h.world.db.admin, w.h.world.bravo, w.foreign.admin);
      for (const op of ['tag.archive', 'tag.unarchive'] as const) {
        const { operand, forms } = pair('tagId', foreignTag, (tagId) => ({ tagId }));
        // eslint-disable-next-line no-await-in-loop
        await refuses(op, operand, ada, 'NOT_FOUND', forms);
      }
      const clientTag = await freshClientTag({
        asPerson: (name, body) => w.person(w.foreign.admin, name, body, 'bravo'),
      });
      for (const op of ['client_tag.rename', 'client_tag.delete'] as const) {
        const { operand, forms } = pair('tagRecordId', clientTag, (tagRecordId) => ({
          tagRecordId,
          expectedRevision: 1,
          ...(op === 'client_tag.rename' ? { name: 'Renamed foreign' } : {}),
        }));
        // eslint-disable-next-line no-await-in-loop -- each refusal has its own audit and state comparison
        await refuses(op, operand, ada, 'CLIENT_TAG_NOT_FOUND', forms);
      }
    },
    120_000,
  );

  it(
    CASE.docs,
    async () => {
      // Docs (#2493): bravo's folder and page are foreign; each answers as a fabricated one does.
      const docs = await seedForeignDocs(w.h.world.db.admin, w.h.world.bravo, w.foreign.admin);
      const cells = [
        [
          'docs.create_folder',
          'parentId',
          docs.folderId,
          (parentId: string) => ({ name: 't', parentId }),
        ],
        [
          'docs.create_page',
          'folderId',
          docs.folderId,
          (folderId: string) => ({ folderId, title: 't', body: 't' }),
        ],
        [
          'docs.update_page',
          'pageId',
          docs.pageId,
          (pageId: string) => ({ pageId, expectedVersion: 1, body: 't' }),
        ],
        // #2514: bravo's folder renamed or moved.
        [
          'docs.rename_folder',
          'folderId',
          docs.folderId,
          (folderId: string) => ({ folderId, name: 't' }),
        ],
        ['docs.move_folder', 'folderId', docs.folderId, (folderId: string) => ({ folderId })],
        ['docs.page', 'pageId', docs.pageId, (pageId: string) => ({ pageId })],
        // #4234: bravo's page named as an alpha voice pack's, read and published.
        ['voice_pack.page', 'pageId', docs.pageId, (pageId: string) => ({ pageId })],
        [
          'voice_pack.publish_page',
          'pageId',
          docs.pageId,
          (pageId: string) => ({ pageId, expectedVersion: 1, ...MARK_READY_PROBE }),
        ],
      ] as const;
      // #4204: bravo's form made in the app, read, changed, published, closed and opened again.
      const form = await seedForeignForm(w.h.world.db.admin, w.h.world.bravo, w.foreign.admin);
      const formCells = FORM_CELLS.map(([op, body]) => [op, 'formId', form, body] as const);
      for (const [op, field, foreignId, body] of [...cells, ...formCells]) {
        const { operand, forms } = pair(field, foreignId, body);
        // eslint-disable-next-line no-await-in-loop
        await refuses(op, operand, ada, 'NOT_FOUND', forms);
      }
    },
    120_000,
  );

  it(
    CASE.duplicate,
    async () => {
      // MP-4-8: the old task names what is duplicated. Bravo's is foreign and
      // answers as a fabricated one does; the copy goes to no client.
      const onOld = (recordId: string) => ({
        recordId,
        client: null,
        title: NOBODY,
        stepNames: [],
      });
      const { operand, forms } = pair('recordId', w.foreign.task.id, onOld);
      await refuses('task.duplicate', operand, ada, 'NOT_FOUND', forms);
    },
    120_000,
  );

  it(
    CASE.gate,
    async () => {
      // Green at 2507a31, RED at 4757d72 (`GATE_NOT_FOUND`); root ruling 2 confirms `NOT_FOUND`
      // with the foreign and fabricated bodies identical byte for byte.
      const decision = { decision: 'approve', note: NOBODY };
      const { gateId, versionId } = w.foreign.proposal;
      await refuses('task.decide', 'gateId', ada, 'NOT_FOUND', {
        foreign: { gateId, versionId, ...decision },
        fabricated: { gateId: randomUUID(), versionId: randomUUID(), ...decision },
      });
      // AW-04: the plan accept is that decision, refused the same way.
      await refuses('task.accept_plan', 'gateId', ada, 'NOT_FOUND', {
        foreign: { gateId, versionId, ...ACCEPTED_PLAN, note: NOBODY },
        fabricated: {
          gateId: randomUUID(),
          versionId: randomUUID(),
          ...ACCEPTED_PLAN,
          note: NOBODY,
        },
      });
    },
    120_000,
  );

  it(
    CASE.liveCorrection,
    async () => {
      // A correction of bravo's and a fabricated one; a request worked under
      // bravo's task and under a fabricated one. Each pair answers alike.
      const { world } = w.h;
      const decision = { decision: 'approve' };
      const theirs = await seedLiveCorrection(
        world.db.app,
        world.bravo,
        w.foreign.task.id,
        w.foreign.admin,
      );
      await refuses('live_correction.decide', 'correctionId', ada, 'NOT_FOUND', {
        foreign: { ...theirs, ...decision },
        fabricated: { correctionId: randomUUID(), versionId: randomUUID(), ...decision },
      });
      await refuses('live_correction.read', 'correctionId', ada, 'NOT_FOUND', {
        foreign: { correctionId: theirs.correctionId },
        fabricated: { correctionId: randomUUID() },
      });
      await refuses('live_correction.receipts', 'correctionId', ada, 'NOT_FOUND', {
        foreign: { correctionId: theirs.correctionId },
        fabricated: { correctionId: randomUUID() },
      });
      await refuses('live_correction.revert', 'correctionId', ada, 'NOT_FOUND', {
        foreign: { correctionId: theirs.correctionId },
        fabricated: { correctionId: randomUUID() },
      });
      const review = { versionDigest: 'sha256:a-version', verdict: 'approve', review: NOBODY };
      await refuses('live_correction.record_review', 'correctionId', ada, 'NOT_FOUND', {
        foreign: { correctionId: theirs.correctionId, ...review },
        fabricated: { correctionId: randomUUID(), ...review },
      });
      const request = C80_REQUEST;
      await refuses('live_correction.request', 'taskId', ada, 'NOT_FOUND', {
        foreign: { ...request, taskId: w.foreign.task.id },
        fabricated: { ...request, taskId: randomUUID() },
      });
    },
    120_000,
  );

  it(
    CASE.review,
    async () => {
      // A review of bravo's and fabricated ids: each pair answers alike.
      const { reviewId, revisionId } = await seedForeignReview(
        w.h.world.db.admin,
        w.h.world.bravo,
        w.foreign.task.id,
        w.foreign.admin,
      );
      await refuses('review.capture', 'revisionId', ada, 'NOT_FOUND', {
        foreign: { revisionId },
        fabricated: { revisionId: randomUUID() },
      });
      await refuses('review.read', 'reviewId', ada, 'NOT_FOUND', {
        foreign: { reviewId },
        fabricated: { reviewId: randomUUID() },
      });
      const page = { pageUrl: PAGE, path: ABOUT, sourceRevision: 'r' };
      await refuses('review.open', 'taskId', ada, 'NOT_FOUND', {
        foreign: { ...page, taskId: w.foreign.task.id },
        fabricated: { ...page, taskId: randomUUID() },
      });
      // A picture bravo's worker landed on that revision, under bravo's lease.
      const pictureId = await seedForeignPicture(
        w.h.world.db.admin,
        w.h.world.bravo,
        revisionId,
        w.foreign.picked,
        w.foreign.admin,
      );
      await refuses('review.picture', 'pictureId', ada, 'NOT_FOUND', {
        foreign: { pictureId },
        fabricated: { pictureId: randomUUID() },
      });
      const spot = {
        type: 'FragmentSelector',
        conformsTo: 'http://www.w3.org/TR/media-frags/',
        value: 'xywh=0,0,9,9',
      };
      const pin = { width: 1480, selector: [spot], body: 'b', audience: 'internal' };
      await refuses('review.pin_comment', 'revisionId', ada, 'NOT_FOUND', {
        foreign: { ...pin, revisionId },
        fabricated: { ...pin, revisionId: randomUUID() },
      });
    },
    120_000,
  );

  it(
    CASE.media,
    async () => {
      // An upload started on bravo's media review, and bravo's task as the start's.
      const db = w.h.world.db.admin;
      const { reviewId } = await seedForeignReview(
        db,
        w.h.world.bravo,
        w.foreign.task.id,
        w.foreign.admin,
      );
      const assetId = await seedForeignAsset(db, w.h.world.bravo, reviewId, w.foreign.admin);
      await refuses('media.upload_start', 'taskId', ada, 'NOT_FOUND', {
        foreign: { ...UPLOAD, taskId: w.foreign.task.id },
        fabricated: { ...UPLOAD, taskId: randomUUID() },
      });
      for (const name of ['media.upload_complete', 'media.upload_abandon'] as const) {
        // oxlint-disable-next-line no-await-in-loop -- each command's pair is timed alone
        await refuses(name, 'assetId', ada, 'NOT_FOUND', {
          foreign: { assetId },
          fabricated: { assetId: randomUUID() },
        });
      }
      await refuses('media.upload_parts', 'assetId', ada, 'NOT_FOUND', {
        foreign: { assetId, want: 1 },
        fabricated: { assetId: randomUUID(), want: 1 },
      });
    },
    120_000,
  );

  it(
    CASE.changeRequest,
    async () => {
      // A change request of bravo's, and a record of bravo's named as the pin.
      const taskId = w.foreign.task.id;
      const review = await seedForeignReview(
        w.h.world.db.admin,
        w.h.world.bravo,
        taskId,
        w.foreign.admin,
      );
      const changeRequestId = await seedForeignChangeRequest(
        w.h.world.db.admin,
        w.h.world.bravo,
        { reviewId: review.reviewId, taskId },
        w.foreign.admin,
      );
      await refuses('review.propose_change', 'commentId', ada, 'NOT_FOUND', {
        foreign: { commentId: taskId, text: 't' },
        fabricated: { commentId: randomUUID(), text: 't' },
      });
      await refuses('review.decide_change', 'changeRequestId', ada, 'NOT_FOUND', {
        foreign: { changeRequestId, decision: 'approve' },
        fabricated: { changeRequestId: randomUUID(), decision: 'approve' },
      });
      // #2117: a fresh worker's own live lease (the world's agent holds one delegation per
      // purpose, which the agent case takes), naming bravo's request or a made-up one.
      const worker = await enrolAgent(
        w.h.world.db,
        w.h.world.alpha,
        w.h.world.ada.actorId as string,
      );
      const own = await w.pickUp(worker, 'an agent lease a change request is named under');
      const agent: Presenter = { kind: 'agent', identity: worker, credential: own.credential };
      const lease = { leaseId: own.leaseId, fence: own.fence };
      await refuses('review.make_change_task', 'changeRequestId', agent, 'NOT_FOUND', {
        foreign: { ...lease, changeRequestId },
        fabricated: { ...lease, changeRequestId: randomUUID() },
      });
    },
    120_000,
  );

  it(
    CASE.reviewDecision,
    async () => {
      // A review of bravo's and fabricated ids: each pair answers alike.
      const { reviewId, revisionId } = await seedForeignReview(
        w.h.world.db.admin,
        w.h.world.bravo,
        w.foreign.task.id,
        w.foreign.admin,
      );
      // The foreign review's digest, so only the id differs between the pair.
      const decision = { digest: 'sha256:0', response: 'approve' };
      await refuses('review.decide', 'reviewId', ada, 'NOT_FOUND', {
        foreign: { ...decision, reviewId },
        fabricated: { ...decision, reviewId: randomUUID() },
      });
      const astra = { digest: 'sha256:0', verdict: 'approve', review: 'r' };
      await refuses('review.record_astra_review', 'reviewId', ada, 'NOT_FOUND', {
        foreign: { ...astra, reviewId },
        fabricated: { ...astra, reviewId: randomUUID() },
      });
      const run = await reviewRun(w);
      const presenter: Presenter = {
        kind: 'agent',
        identity: run.agent,
        credential: run.credential,
      };
      await refuses('review.record_run_review', 'revisionId', presenter, 'NOT_FOUND', {
        foreign: { ...run.body, revisionId },
        fabricated: { ...run.body, revisionId: randomUUID() },
      });
    },
    120_000,
  );

  it(
    CASE.board,
    async () => {
      // Green at 2507a31. RED at 4757d72: `task.board` takes a board identifier
      // (`reads/dispatch.ts:241-243`) and answers 200 `{ tasks: [] }` for one
      // that is not alpha's. Case 1 asks `NOT_FOUND`, and case 3 says a denied
      // list is never empty. `task.move` refuses the same identifier
      // `NOT_FOUND` (`commands/tasks-place.ts:113-122`).
      await refuses('task.board', 'board', ada, 'NOT_FOUND', {
        foreign: { board: w.foreign.task.id },
        fabricated: { board: randomUUID() },
      });
    },
    120_000,
  );

  it(
    CASE.agent,
    async () => {
      // RED at 2507a31 on bytes alone (root ruling 2): the refusal text echoes
      // the presented id, so the forms differ. DELEGATION_OUT_OF_PURPOSE at
      // `authority/delegations.ts:360`; LEASE_NOT_OWNED at
      // `core-runtime/src/heartbeat.ts:82` and `core-runtime/src/handback.ts:147`.
      const own = await w.pickUp(w.h.world.agent, 'the agent’s own work');
      const agent: Presenter = {
        kind: 'agent',
        identity: w.h.world.agent,
        credential: own.credential,
      };
      const sibling = await w.h.freshTask('a sibling outside the delegation');
      const f = w.foreign;
      const other = w.otherPicked;
      const byRecord: readonly [CommandName, Body][] = [
        ['task.read', {}],
        ['task.comment', { body: NOBODY, audience: 'internal' }],
      ];
      for (const [op, extra] of byRecord) {
        // eslint-disable-next-line no-await-in-loop
        await refuses(op, 'recordId', agent, 'DELEGATION_OUT_OF_PURPOSE', {
          foreign: { recordId: f.task.id, ...extra },
          fabricated: { recordId: randomUUID(), ...extra },
          'same business': { recordId: sibling.id, ...extra },
        });
      }
      for (const [op, extra] of byLease(w.h.world.agent.actorId)) {
        const forms = {
          foreign: { leaseId: f.picked.leaseId, fence: f.picked.fence, ...extra },
          fabricated: { leaseId: randomUUID(), fence: 1, ...extra },
          'same business': { leaseId: other.leaseId, fence: other.fence, ...extra },
        };
        const apart = { 'same business': 'DELEGATION_OUT_OF_PURPOSE' };
        // eslint-disable-next-line no-await-in-loop
        await refuses(op, 'leaseId', agent, 'LEASE_NOT_OWNED', forms, apart);
      }
      await capturesUnderOwnLease(w, refuses, agent, own);
    },
    300_000,
  );

  it(
    CASE.pickup,
    async () => {
      // Green at 2507a31. RED at 4757d72 for the third form: the answer for a reservation another
      // agent already claimed names the lease that claimed it ("already claimed
      // by lease <id>"), an alpha identifier this agent was never given. No
      // delegation is live here, so nothing else would have shown it one.
      const agent: Presenter = { kind: 'agent', identity: w.h.world.agent };
      await refuses('task.pickup', 'reservationId', agent, 'RESERVATION_NOT_CLAIMABLE', {
        foreign: { reservationId: w.foreign.picked.reservationId },
        fabricated: { reservationId: randomUUID() },
        'same business': { reservationId: w.otherPicked.reservationId },
      });
    },
    120_000,
  );

  it(
    CASE.targetFree,
    async () => {
      // The nine that name no identifier (`cd-alternatives.ts`, where the matrix
      // reads its not-applicable rows from): a positive request moves and shows
      // nothing of bravo's, and a target it would ignore is refused. The reading
      // is TRANSACTION-CONTRACT line 113, accepted by root ruling 3. Each aimed
      // probe is also audited: one refused row in the prober's own business,
      // alpha, and none in bravo (ledger I03, I13).
      const answered: Record<string, string> = {};
      const audited: string[] = [];
      for (const [op, listed] of TARGET_FREE) {
        /* eslint-disable no-await-in-loop -- one operation at a time */
        // Who is timing what is an owner or admin's to read (#3660), and ada is a member.
        const { ada: member } = w.h.world;
        const caller = op === 'time.team' ? await teamTimersCaller(w.h.world) : member;
        // The breach drill's body names an incident, so its positive request
        // needs one of alpha's, and a published runbook to draft from (C81).
        // The mode moves to real only once every gate item is done (S0-5), and
        // tested backups is recorded on a restore drill stamped as passed.
        if (op === 'operations.record_gate_item') {
          await gateEvidence(w.h.world.db, w.h.world.alpha, caller);
        }
        if (op === 'operations.change_installation_mode') await gateReady(w, caller);
        const body =
          op === 'privacy.draft_breach_notices' ? await drillReady(w, caller, listed) : listed;
        const before = await domainState(w.h, [bravo]);
        const positive = await w.person(caller, op, body);
        expect(positive.code, `${op}: ${JSON.stringify(positive.body)}`).toBe('ok');
        expect(JSON.stringify(positive.body), op).not.toContain(w.foreign.task.id);
        expect(JSON.stringify(positive.body), op).not.toContain(w.foreign.admin.personId);
        const aimedBody = { operationId: randomUUID(), ...body, recordId: w.foreign.task.id };
        const mark = await auditMark(w.h);
        const aimed = await w.person(caller, op, aimedBody);
        const rows = await auditSince(w.h, mark);
        expect(await domainState(w.h, [bravo]), `${op}: bravo`).toStrictEqual(before);
        /* eslint-enable no-await-in-loop */
        expect(JSON.stringify(aimed.body), op).not.toContain(w.foreign.admin.personId);
        answered[op] = aimed.code;
        expect(
          rows.filter((row) => row.business_id === bravo),
          `${op}: bravo audit`,
        ).toEqual([]);
        expectAudited(`${op} aimed at bravo`, rows, {
          businessId: alpha,
          actorId: caller.actorId as string,
          command: op,
          operationId: READS.includes(op) ? null : aimedBody.operationId,
          outcome: 'refused',
          refusalCode: 'COMMAND_BODY_INVALID',
          body: aimedBody,
        });
        audited.push(op);
      }
      // Green at 2507a31. RED at 4757d72 for the five reads: a read takes a `recordId` it has no
      // use for and answers as if it had not been sent (the target check,
      // `commands/prepare.ts` `refuseIrrelevantTarget`, runs on the command path only).
      expect(answered).toStrictEqual(
        Object.fromEntries(TARGET_FREE.map(([op]) => [op, 'COMMAND_BODY_INVALID'])),
      );
      // SC2 audit, 9/9: every aimed probe left its one row at home.
      expect(audited).toStrictEqual(TARGET_FREE.map(([op]) => op));
      console.log(
        `identifier-negatives: SC2 audit ${String(audited.length)}/${String(TARGET_FREE.length)} in alpha, 0 in bravo`,
      );
    },
    300_000,
  );
});
