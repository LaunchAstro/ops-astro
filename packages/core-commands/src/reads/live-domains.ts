// SPDX-License-Identifier: AGPL-3.0-only
import {
  clientsReached,
  heldScopes,
  checkAuthority,
  subjectsOf,
  EFFECTIVE_GRANTS,
  type Session,
  type TenantQuery,
} from '../../../core-records/src/index.ts';
import { isCommandRefusal } from '../commands/refusal.ts';
import { serveUnaudited } from './dispatch.ts';
import type { ReadRequest } from './requests.ts';
import { isInternalReader } from './tasks.ts';
import { seesTeamTimers } from './team-timers-role.ts';

/** Each domain uses the read's complete authority, including gates inside serve. */
const READS: Readonly<Record<string, ReadRequest>> = {
  docs: { read: 'docs.tree' },
  settings: { read: 'settings.read' },
  access: { read: 'access.read' },
  people: { read: 'team.list' },
  account: { read: 'preference.read' },
  secrets: { read: 'secret.list' },
  automation: { read: 'automation.registry' },
  connections: { read: 'connection.fleet' },
  operations: { read: 'operations.read' },
  finance: { read: 'finance.skill_costs' },
  allowance: { read: 'conversation.allowance' },
  corrections: { read: 'live_correction.list' },
  agents: { read: 'agent.mine' },
  'agent-history': { read: 'conversation.list' },
  services: { read: 'service.list' },
};

const PRIVATE = new Set(['account', 'agents', 'agent-history']);

function scopedRead(kind: string, id: string): ReadRequest | undefined {
  if (kind === 'client') return { read: 'record.get', recordId: id };
  if (kind === 'questionnaire') return { read: 'questionnaire.get', clientId: id };
  if (kind === 'client-login') return { read: 'client_login.get', clientId: id };
  if (kind === 'review') return { read: 'review.read', reviewId: id };
  if (kind === 'agent-conversation') return { read: 'conversation.read', conversationId: id };
  return undefined;
}

/** A whole-book listener needs a business grant; a scoped listener hears its client ids only. */
async function clientChannels(
  tx: TenantQuery,
  session: Session,
): Promise<readonly string[] | undefined> {
  const subjects = subjectsOf(session).filter((subject) => subject.within === undefined);
  const clients = await clientsReached(tx, subjects);
  if (clients === null) return undefined;
  const [row] = await tx.query<{ business: boolean }>(
    `${EFFECTIVE_GRANTS}
     select exists (select 1 from effective e
       where e.business_id = $1 and e.scope_kind = 'business'
         and exists (select 1 from unnest($2::text[], $3::uuid[]) s(kind,id)
           where s.kind = e.subject_kind and s.id = e.subject_id)) as business`,
    [tx.businessId, subjects.map((s) => s.kind), subjects.map((s) => s.id)],
  );
  return row?.business === true
    ? ['clients']
    : clients.map((client) => `client:${client.clientId}`);
}

async function scopedChannels(
  tx: TenantQuery,
  session: Session,
  topic: 'finance' | 'connections' | 'secrets',
): Promise<string[]> {
  const scopes = await heldScopes(tx, subjectsOf(session), {
    collection: topic === 'finance' ? 'finance' : topic === 'secrets' ? 'custody' : 'connection',
    action: topic === 'secrets' ? 'manage' : 'read',
  });
  return scopes.some((scope) => scope.kind === 'business')
    ? [topic]
    : scopes.filter((scope) => scope.kind === 'party').map((scope) => `${topic}:${scope.id}`);
}

async function correctionChannels(
  tx: TenantQuery,
  session: Session,
  corrections: readonly { readonly correctionId: string }[],
): Promise<string[]> {
  const run = await checkAuthority(tx, subjectsOf(session), {
    collection: 'run',
    action: 'write',
    scope: { kind: 'business', id: null },
  });
  const tasks = await checkAuthority(tx, subjectsOf(session), {
    collection: 'task',
    action: 'read',
    scope: { kind: 'business', id: null },
  });
  return run.ok && tasks.ok
    ? ['corrections']
    : corrections.map((row) => `correction:${row.correctionId}`);
}

/** Refused domains are absent. No content from these reads leaves the mint. */
export async function domainAdmissions(
  tx: TenantQuery,
  session: Session,
  domains: readonly string[],
): Promise<ReadonlyMap<string, readonly string[]>> {
  const served = new Map<string, readonly string[]>();
  for (const topic of domains) {
    if (topic === 'clients') {
      if (!isInternalReader(session.roleKey)) continue;
      // eslint-disable-next-line no-await-in-loop -- one transaction's authority reads in order.
      const channels = await clientChannels(tx, session);
      if (channels !== undefined) served.set(topic, [...channels, `person:${session.personId}`]);
      continue;
    }
    if (topic === 'timing') {
      // Who is timing what now (#3660, Q77): an owner or admin of the business alone.
      if (isInternalReader(session.roleKey) && seesTeamTimers(session.roleKey)) {
        served.set(topic, ['timing', `person:${session.personId}`]);
      }
      continue;
    }
    const [kind = '', id] = topic.split(':');
    // Client logins may follow only their granted questionnaire, never internal domains.
    if (!isInternalReader(session.roleKey) && kind !== 'questionnaire') continue;
    const request = id === undefined ? READS[kind] : scopedRead(kind, id);
    if (request === undefined) continue;
    // eslint-disable-next-line no-await-in-loop -- use the read's complete gate, not only its declared key.
    const { outcome } = await serveUnaudited(tx, session, request);
    if (!isCommandRefusal(outcome)) {
      let channels = [PRIVATE.has(topic) ? `${topic}:${session.personId}` : topic];
      if (topic === 'finance' || topic === 'connections' || topic === 'secrets') {
        // eslint-disable-next-line no-await-in-loop -- same scoped authority as the admitted read.
        channels = await scopedChannels(tx, session, topic);
      }
      if (topic === 'corrections' && 'corrections' in outcome) {
        // eslint-disable-next-line no-await-in-loop -- filtered correction scope in the same transaction.
        channels = await correctionChannels(tx, session, outcome.corrections);
      }
      served.set(topic, [...channels, `person:${session.personId}`]);
    }
  }
  return served;
}
