// SPDX-License-Identifier: AGPL-3.0-only
//
// CQ-8, the parts a reader can check without a database: the runtime
// transactions are split into named steps short enough to review, and every
// advisory lock goes through one helper.

import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { parseSync } from 'vite';
import { describe, expect, it } from 'vitest';
import { classifyAll } from './cq-8-support.ts';

const ROOT = join(import.meta.dirname, '..', '..');
const RUNTIME = join(ROOT, 'packages', 'core-runtime', 'src');

/**
 * Each function in `file` that has a body, with its length in lines from its
 * first line to its closing brace: top-level declarations, and functions held
 * in a top-level `const`. A nested helper counts inside the function holding it.
 */
function functionLengths(file: string): readonly { name: string; lines: number }[] {
  const text = readFileSync(file, 'utf8');
  const lineOf = (at: number) => text.slice(0, at).split('\n').length;
  const found: { name: string; lines: number }[] = [];
  const measure = (name: string, node: { start: number; end: number }) =>
    found.push({ name, lines: lineOf(node.end) - lineOf(node.start) + 1 });
  for (const top of parseSync(file, text, { lang: 'ts' }).program.body) {
    const statement =
      top.type === 'ExportNamedDeclaration' && top.declaration ? top.declaration : top;
    if (statement.type === 'FunctionDeclaration' && statement.body)
      measure(statement.id?.name ?? '(anonymous)', statement);
    if (statement.type === 'VariableDeclaration') {
      for (const declaration of statement.declarations) {
        const value = declaration.init;
        if (value?.type === 'ArrowFunctionExpression' || value?.type === 'FunctionExpression')
          measure(
            declaration.id.type === 'Identifier' ? declaration.id.name : '(pattern)',
            declaration,
          );
      }
    }
  }
  return found;
}

function sourceFiles(directory: string): readonly string[] {
  return readdirSync(directory, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile() && /\.tsx?$/u.test(entry.name))
    .map((entry) => join(entry.parentPath, entry.name));
}

describe('CQ-8 runtime structure', () => {
  it('CQ-8 function size: no function in decide, pickup, handback or heartbeat is longer than 120 lines', () => {
    const long = ['decide.ts', 'pickup.ts', 'handback.ts', 'heartbeat.ts'].flatMap((name) =>
      functionLengths(join(RUNTIME, name))
        .filter((fn) => fn.lines > 120)
        .map((fn) => `${name} ${fn.name} ${String(fn.lines)}`),
    );
    expect(long).toEqual([]);
    // The measure itself: it finds the transactions it is meant to bound.
    const named = functionLengths(join(RUNTIME, 'handback.ts')).map((fn) => fn.name);
    expect(named).toContain('handback');
  });
});

describe('CQ-8 runtime structure', () => {
  it('CQ-8 function size: recovery is split into the classifier, lease retirement, authority loss and the sweep, none over 600 lines', () => {
    const parts = sourceFiles(join(RUNTIME, 'recovery'));
    expect(parts.map((file) => relative(RUNTIME, file)).toSorted()).toEqual([
      'recovery/authority-loss.ts',
      // AW-10: a broker call as its step's effect: the sweep's, the pass's and a person's half.
      'recovery/broker-effect.ts',
      'recovery/classifier.ts',
      // T3e1: a drop, and the work coming back from it.
      'recovery/drop.ts',
      // The effect register's lookup type, a leaf so broker-effect and reconcile import no cycle.
      'recovery/effect-lookup.ts',
      'recovery/lease-retirement.ts',
      // T3d1: a person's recorded outcome, and the pass's reconciliation phase.
      // T3e2: one report per outage.
      'recovery/outage.ts',
      'recovery/outcome.ts',
      'recovery/reconcile.ts',
      // T3b: the reconciliation pass's lease-expiry phase.
      'recovery/sweep.ts',
      'recovery/unclassified.ts',
      // T3c: a person's write-off of an unknown hold.
      'recovery/write-off.ts',
      // #2321: the pass stops a replacement held for a written-off step.
      'recovery/written-off-replacements.ts',
    ]);
    for (const file of [...parts, join(RUNTIME, 'recovery.ts')]) {
      expect(readFileSync(file, 'utf8').split('\n').length, file).toBeLessThanOrEqual(600);
    }
  });

  it('CQ-8 one lock path: each advisory lock appears once in product code, in its one helper', () => {
    const product = [join(ROOT, 'packages'), join(ROOT, 'apps')].flatMap(sourceFiles);
    const takers = product.flatMap((file) => {
      const text = readFileSync(file, 'utf8');
      const hits = text.match(/pg_(?:try_)?advisory(?:_xact)?_lock(?:_shared)?\b/gu) ?? [];
      return hits.map((hit) => `${relative(ROOT, file)} ${hit}`);
    });
    // `advisoryLock`, which waits, and `tryAdvisoryLock` (#4004), which asks once.
    expect(takers.toSorted()).toEqual([
      'packages/core-records/src/tenancy/database.ts pg_advisory_xact_lock',
      'packages/core-records/src/tenancy/try-advisory-lock.ts pg_try_advisory_xact_lock',
    ]);
  });
});

/** The callers `advisoryLockCallers` must find, each a decision with its reason. */
const ADVISORY_LOCK_CALLERS: readonly string[] = [
  // The outbox forwarder's one lock, alone in its own transaction: no command order.
  'apps/forwarder/forward.ts',
  // C59: a login's one wrong-code lock, keyed by its subject's digest in
  // every business, taken first in a factor route's check transaction.
  'packages/core-commands/src/commands/account-factor-checks.ts',
  // An agent write's last judgement takes the business's audit chain key
  // before its session-ending keys, as the ending's own writer does.
  'packages/core-commands/src/commands/agent-standing.ts',
  // C52-A: a change's last ask after its session takes the business's audit
  // chain key before `sessionEndedSince`, so no ending commits between them.
  'packages/core-commands/src/commands/automation-approvals.ts',
  // #1292: availability's own entry point asks its session again after the
  // audit chain's key, as C52-A's last ask does, so a sign-out still to commit
  // waits for the write and one committed since the door refuses it.
  'packages/core-commands/src/commands/availability.ts',
  // Route B's carriage judgement: the subject's and the session's ending keys,
  // shared, held through a carried call's offer and send, as a write's last ask holds them.
  'packages/core-commands/src/commands/carriage-origin.ts',
  // One import per business, before matching, nested command identities and the audit chain.
  'packages/core-commands/src/commands/client-import.ts',
  // #1088 (Sol PRV-oa-1088-SC1, SEC1-1): a question's keep takes the audit
  // chain's key after its page task's share lock, so
  // its grant and page-read re-asks come after every wait.
  'packages/core-commands/src/commands/conversation-context.ts',
  'packages/core-commands/src/commands/conversation-lifecycle.ts',
  // API-2 reads take the chain after their first serve's locks, then re-serve
  // and audit the final answer while the chain is held.
  'packages/core-commands/src/commands/credential-not-live.ts',
  // #2412: replay holds the audit key after access and the credential row,
  // before session-ending keys and the current scope and expiry checks.
  'packages/core-commands/src/commands/credential-write.ts',
  // #3342: one key per business for a form's enquiries, taken before the look for an earlier
  // delivery, the hour's count and the match, so two at once cannot both find nobody.
  'packages/core-commands/src/commands/enquiry-land.ts',
  // #932: the operation identity's key, first in every identified call.
  'packages/core-commands/src/commands/envelope.ts',
  // #4004: one key per business and signal told, asked for once, before the audit chain.
  'packages/core-commands/src/commands/file-sweep-telling.ts',
  // C80 (#1002 F3-F6): a correction write takes the audit chain's key after
  // its row locks, so its authority re-read comes
  // after every wait.
  'packages/core-commands/src/commands/live-correction-standing.ts',
  // #1999 D3: an address's one key across every business, taken by an invitation's create,
  // resend and accept and the agent login tool before their rows, then the lookup asked.
  'packages/core-commands/src/commands/login-address.ts',
  // MP-14-10a: a mandate command's last ask takes the audit chain key after
  // its write, as C52-A's does, before `sessionEndedSince` (PRV-oa-1053-R1).
  'packages/core-commands/src/commands/mandate-authority.ts',
  'packages/core-commands/src/commands/occurrence-run.ts',
  'packages/core-commands/src/commands/prepare.ts',
  // #3369: a profile save takes the audit chain's key before its session and
  // standing are asked again, as availability's does, so a sign-out still to
  // commit waits for the write and one committed since refuses it.
  'packages/core-commands/src/commands/profiles.ts',
  // #4004: the operation identity's key first, as the envelope does, but asked for once.
  'packages/core-commands/src/commands/reference-removal-finish.ts',
  // C35-X (#2165): a review capture's claim, land and pin carry judge their lease again
  // after the audit chain's key, so the lease is checked after the envelope's last wait.
  'packages/core-commands/src/commands/review-captures.ts',
  // C57 part B (#2117): the worker's change-request task takes the audit chain's key after
  // placing its task, so the lease is judged after the envelope's last wait.
  'packages/core-commands/src/commands/review-change-task.ts',
  // #1224: assigning another person's agent takes the audit chain's key after
  // its write, so its `agent:assign` re-ask comes after every wait.
  'packages/core-commands/src/commands/tasks-agent.ts',
  // #1248: launching another person's agent re-asks its `agent:assign` the same way.
  'packages/core-commands/src/commands/tasks-launch.ts',
  'packages/core-custody/src/broker-reserve.ts',
  // AW-07b: the mail cap, counted under one lock per business and client or person.
  'packages/core-custody/src/email-class.ts',
  // C32: the business's one access lock, taken first by every change to
  // who may do what (a grant given, a grant revoked, access ended),
  // inside the handler's transaction.
  'packages/core-records/src/authority/access.ts',
  // Reads take the provider binding shared after access and before client rows.
  'packages/core-records/src/authority/agent-model-binding.ts',
  // #825: one share of a record with a person (`record-share:<business>:<collection>:<record>:<person>`),
  // taken after the record's row and before the look for a live share, so two callers get the one grant.
  'packages/core-records/src/authority/shares.ts',
  // C52-A (PRV-oa-984-R2.1): the session-ending keys, exclusive for an ending,
  // in one order: the audit chain, the login's subject, each session sorted.
  'packages/core-records/src/identity/ending-keys.ts',
  // #770, #901: a business's one first-sighting lock, taken by `resolveIdentifier` only when it
  // finds nobody or a person with no link of their own, so two first observations make one person
  // and two batches of them queue. #3964: and its identifier lock, shared by every resolution and
  // taken alone, before any row, by a change to a contact's card that carries an email or a phone.
  'packages/core-records/src/identity/identifier-locks.ts',
  // A renewable session's one renewal key (`session-renewal:<session>`), with
  // a five-second lock timeout, held only inside a transaction that calls no
  // provider; taken after the login's resolution and before the session's
  // renewal row and its ending, and never by an ending's own writer.
  'packages/core-records/src/identity/renewals.ts',
  // C59: a login's one factor lock (`second-factor-subject:<digest>`), keyed
  // by its subject's digest in every business, taken first in a factor
  // route's record transaction, before the person's row.
  'packages/core-records/src/identity/second-factor.ts',
  // C52-A and C40: a write's last ask takes the subject's and the session's
  // ending keys shared; a reset's window open takes the subject's alone, and a
  // provider sign-out its session's alone, as neither writes an audit event.
  // #1037: a reset's spend takes one installation-wide room key before that window.
  'packages/core-records/src/identity/sessions.ts',
  // #2717: sign-in's business step holds the audit chain, subject and session
  // ending keys shared before it judges; ending a half-made sign-in takes its
  // session's key alone, as a provider sign-out does.
  'packages/core-records/src/identity/sign-in.ts',
  // C81 (#653): one publication of a legal document at a time, taken after the
  // version's row lock and the register's, so the order checked is the order stamped.
  'packages/core-records/src/operations/legal-documents.ts',
  // C81: the overseas-services register's one lock per business, taken
  // by a change and by a privacy policy's draft, approval and publication
  // before reading the register, inside the handler's transaction.
  'packages/core-records/src/operations/overseas-services.ts',
  // Catalogue #463: the settings install lock (`<business id>:business_settings`),
  // exclusive for the install and shared for the sign-off and four-eyes reads,
  // so a first settings row cannot commit past a decision that found none.
  'packages/core-records/src/records/business-settings.ts',
  // #2643: one Xero ContactID's key (`external-id:<business>:<system>:<id>`),
  // taken after the client's row and before the check that no other client
  // holds it, so every setter of one ContactID queues and the check is exact.
  'packages/core-records/src/records/external-ids.ts',
  'packages/core-records/src/tasks/placement.ts',
  // Channel creation and rename serialise each normalised name within its business.
  'packages/core-records/src/team/channels.ts',
  // C71-D: a direct pair's one lock, so two first messages start one conversation, and a
  // conversation's one lock, so a message and a read marker are stamped in commit order.
  'packages/core-records/src/team/conversations.ts',
  'packages/core-records/src/tenancy/database.ts',
  'packages/core-records/src/tenancy/limit.ts',
  'packages/core-records/src/tenancy/try-advisory-lock.ts',
  // #3187: the audit chain's own key (the business id), after the client's row, as a reference
  // start's judge takes it: held here to commit, so a start is counted under it whoever judged.
  'packages/core-records/src/voice/reference-quota.ts',
  'packages/core-runtime/src/locks.ts',
];

/** Who calls `advisoryLock` or `tryAdvisoryLock`, sorted: a new one is a decision, not a drift. */
function advisoryLockCallers(): readonly string[] {
  const product = [join(ROOT, 'packages'), join(ROOT, 'apps')].flatMap(sourceFiles);
  return product
    .filter((file) => /\b(?:advisoryLock|tryAdvisoryLock)\(/u.test(readFileSync(file, 'utf8')))
    .map((file) => relative(ROOT, file))
    .toSorted();
}

describe('CQ-8 runtime structure', () => {
  it('CQ-8 one lock path: the runtime, the envelope and placement take advisory locks only through the helper', () => {
    expect(advisoryLockCallers()).toEqual(ADVISORY_LOCK_CALLERS);
  });

  it('CQ-8 one lock path: locks.ts states where the command-layer locks sit in the order', () => {
    const text = readFileSync(join(RUNTIME, 'locks.ts'), 'utf8');
    expect(text).toMatch(/command-layer locks/iu);
    expect(text).toMatch(/before any lock `acquire` takes/iu);
  });
});

/** One advisory lock statement as the helper sends it. */
const lock = (key: string, shared = false) => ({
  text: `select pg_advisory_xact_lock${shared ? '_shared' : ''}(hashtextextended($1, 0))`,
  parameters: [key],
});

describe('CQ-8 lock classes', () => {
  const business = '0e928700-ac2b-4f6e-9a51-6b1d2c3e4f50';

  it('CQ-8 lock classes: the audit chain key and the ending keys after it are the tail of the order, not command-layer locks', () => {
    expect(
      classifyAll([
        lock(`operation:${business}:actor:digest`),
        lock(`${business}:decision`),
        lock(business),
        lock('session-ending:subject:someone', true),
        lock('session-ending:session:a-session', true),
      ]),
    ).toEqual(['command', 'ordered', 'tail', 'tail', 'tail']);
  });

  it('CQ-8 lock classes: an ending key before the audit chain key stays a command-layer lock', () => {
    expect(
      classifyAll([
        lock('session-ending:subject:someone', true),
        lock(`task.siblings:${business}:set`),
        lock(business),
      ]),
    ).toEqual(['command', 'command', 'tail']);
  });
});
