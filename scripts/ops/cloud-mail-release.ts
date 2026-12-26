// SPDX-License-Identifier: AGPL-3.0-only
//
// Releasing hosted mail for one class of recipient (#3890).
//
//   node scripts/ops/cloud-mail.ts release staff|client [--send-waiting] [--apply]
//
// Without `--apply` it looks and changes nothing (cloud-mail-look.ts). With it, the installation's
// operator is asked for first (`requireOperatingOperator`), then a phrase naming the class is
// typed at a terminal, and the release runs as the operator's authorised act.
//
// What waited while mail was off goes only when `--send-waiting` was given and its own phrase
// typed. Otherwise the release holds it back in its own transaction (cloud-mail-waiting.ts),
// before the switch opens, and reads that nothing waits any more, or it changes nothing.
//
// A pass that is running may stand between its check of one mail and its send, so a release never
// runs beside one: it takes the gate's row lock, which every pass needs to start, and refuses
// while a pass holds the lease.
//
// Nothing printed holds an address, a name, a key or the switch's stored evidence.

import { parseArgs } from 'node:util';
import { writeAuditEvent } from '../../packages/core-commands/src/commands/audit.ts';
import { payloadDigest } from '../../packages/core-digest/src/index.ts';
import type { AdminConnection } from '../../packages/core-records/src/index.ts';
import { authorisedAct, heldFor } from './authorised-act.ts';
import { mailSwitch, switchSaid, type MailSwitch } from './cloud-mail-control.ts';
import {
  classesAfter,
  faults,
  functionFault,
  lookAtMail,
  lookSaid,
  seen,
  type MailLook,
  type ReleaseOrder,
} from './cloud-mail-look.ts';
import {
  holdWaiting,
  mailWaiting,
  RELEASE_CLASSES,
  type ReleaseClass,
} from './cloud-mail-waiting.ts';
import { recordDeployment, type Gate } from './operator.ts';
import { Refusal } from './staging-reset.ts';

type Admitted = Extract<Gate, { ok: true }>;
type Say = (line: string) => void;

/** What a run reaches besides the database; a test hands in its own. */
export interface ReleaseSeams {
  /** The installation's own Supabase address, where the sending function answers. */
  readonly origin: string;
  readonly gate: () => Promise<Gate>;
  /** What was typed, or undefined when there is no terminal to type at. */
  readonly ask: (question: string) => Promise<string | undefined>;
  readonly request: typeof fetch;
  readonly say: Say;
}

/** One class by name, or undefined: a missing, unknown or second one is never guessed at. */
export const releaseClass = (named: readonly string[]): ReleaseClass | undefined =>
  named.length === 1 ? RELEASE_CLASSES.find((one) => one === named[0]) : undefined;

export function releaseOrder(args: readonly string[]): ReleaseOrder {
  const usage = 'name one class: release staff|client [--send-waiting] [--apply]';
  let parsed;
  try {
    parsed = parseArgs({
      args: [...args],
      allowPositionals: true,
      options: { apply: { type: 'boolean' }, 'send-waiting': { type: 'boolean' } },
    });
  } catch {
    throw new Refusal(usage);
  }
  const only = releaseClass(parsed.positionals);
  if (only === undefined) throw new Refusal(usage);
  return {
    only,
    sendWaiting: parsed.values['send-waiting'] === true,
    apply: parsed.values.apply === true,
  };
}

/** The phrase that releases: the choice about what waited is in the words. */
export const phraseFor = ({ only, sendWaiting }: ReleaseOrder): string =>
  sendWaiting ? `release ${only} and send what waited` : `release ${only}`;

/** The release's audit event, as the operator, and the switch opened with it. */
async function open(
  query: AdminConnection['execute'],
  { operator }: Admitted,
  before: MailLook,
  { only, sendWaiting }: ReleaseOrder,
): Promise<MailSwitch> {
  const { businessId, personId } = operator;
  const [actor] = await query<{ id: string }>(
    `select id from public.actors
      where business_id = $1 and person_id = $2 and kind = 'person' and active`,
    [businessId, personId],
  );
  if (actor === undefined) throw new Refusal('the operator has no active actor');
  const classes = classesAfter(before, only);
  const waited = sendWaiting ? 'sent' : 'held back';
  const audit = await writeAuditEvent(
    { businessId, query },
    {
      actorId: actor.id,
      command: `mail.release_${only}`,
      outcome: 'applied',
      payloadDigest: payloadDigest({ class: only, waited, classes }),
    },
  );
  const evidence = [before.evidence, `${only} released, what waited ${waited}, audit ${audit.id}`]
    .filter((part) => part !== null)
    .join('; ');
  await query(
    `update ops.mail_control set mode = 'live', release_classes = $1, release_evidence = $2
      where singleton`,
    [classes, evidence],
  );
  return { mode: 'live', classes, evidence };
}

/** The holding back, the audit event and the switch, in one transaction under the gate's lock, or none. */
async function release(
  admin: AdminConnection,
  gate: Admitted,
  looked: MailLook,
  order: ReleaseOrder,
  origin: string,
): Promise<MailSwitch> {
  const { only, sendWaiting } = order;
  return await admin.transaction(
    async (query) => {
      await query("select set_config('app.business_id', $1, true)", [gate.operator.businessId]);
      await query('select singleton from ops.mail_control where singleton for update');
      const now = await lookAtMail(query, only, origin);
      if (seen(now) !== seen(looked) || faults(now, order).length > 0)
        throw new Refusal('something changed since the look: look again');
      if (now.passRunning)
        throw new Refusal('a sending pass is running: wait a minute, then run this again');
      await holdWaiting(query, only, sendWaiting);
      if (!sendWaiting && (await mailWaiting(query, only)).some((one) => one.waiting > 0))
        throw new Refusal('new mail arrived during the release: look again');
      return await open(query, gate, now, order);
    },
    { deadline: Date.now() + 15_000 },
  );
}

/** The act over: the switch read back, the deployment record, and whether both hold. */
async function readBack(
  admin: AdminConnection,
  gate: Admitted,
  done: MailSwitch,
  order: ReleaseOrder,
  say: Say,
): Promise<0 | 1> {
  const now = await mailSwitch(admin.execute);
  const same =
    now.mode === done.mode &&
    now.classes.join() === done.classes.join() &&
    now.evidence === done.evidence;
  say(`cloud-mail: released ${order.only}. The switch now reads: ${switchSaid(now)}.`);
  if (!same)
    say('cloud-mail: NOT AS RELEASED: somebody changed the switch since. Run pause if in doubt.');
  try {
    const waited = order.sendWaiting ? 'sent' : 'held back';
    await recordDeployment(gate, { act: 'mail.release', class: order.only, waited });
  } catch {
    say('cloud-mail: the release stands and is audited; its deployment record was not written.');
    return 1;
  }
  return same ? 0 : 1;
}

export const refused = (say: Say, why: readonly string[]): 1 => {
  for (const line of why) say(`cloud-mail: REFUSED: ${line}.`);
  say('cloud-mail: nothing was changed.');
  return 1;
};

/** The release as the operator's act; one no longer the operator is refused before it begins. */
async function asOperator(gate: Admitted, work: () => Promise<MailSwitch>): Promise<MailSwitch> {
  const done = await heldFor(async (act) => await authorisedAct(gate, act), work);
  if ('ran' in done) return done.ran;
  throw new Refusal(
    /no longer holds/u.test(done.refused) ? done.refused : 'the operator could not be asked again',
  );
}

async function lookThenRelease(
  admin: AdminConnection,
  order: ReleaseOrder,
  { origin, gate, ask, request, say }: ReleaseSeams,
): Promise<0 | 1> {
  const admitted = order.apply ? await gate() : undefined;
  if (admitted?.ok === false) return refused(say, [admitted.reason]);
  const looked = await admin.transaction(
    async (query) => {
      await query('set transaction read only');
      return await lookAtMail(query, order.only, origin);
    },
    { deadline: Date.now() + 10_000 },
  );
  for (const line of lookSaid(looked, order)) say(line);
  const sender = await functionFault(origin, request);
  const why = [...looked.missing, ...faults(looked, order)];
  if (sender !== undefined) why.unshift(sender);
  if (why.length > 0) return refused(say, why);
  if (admitted === undefined) {
    say('cloud-mail: ready. Nothing was changed. Add --apply to release.');
    return 0;
  }
  const phrase = phraseFor(order);
  const typed = await ask(`Type "${phrase}" to go on: `);
  if (typed === undefined) return refused(say, ['there is no terminal to type the words at']);
  if (typed !== phrase) return refused(say, ['those are not the words']);
  const done = await asOperator(
    admitted,
    async () => await release(admin, admitted, looked, order, origin),
  );
  return await readBack(admin, admitted, done, order, say);
}

/** Look, and with `apply` ask, release and read back, on a connection already made. */
export async function runMailRelease(
  admin: AdminConnection,
  order: ReleaseOrder,
  seams: ReleaseSeams,
): Promise<0 | 1> {
  try {
    return await lookThenRelease(admin, order, seams);
  } catch (error) {
    // A refusal is only ever thrown before a commit; any other fault is the caller's to read back.
    if (error instanceof Refusal) return refused(seams.say, [error.message]);
    throw error;
  }
}
