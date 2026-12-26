// SPDX-License-Identifier: AGPL-3.0-only
//
// The made-up answers for SL09's two settings pages, Access (C32) and
// Telemetry (C34), and the people and clients every made-up read shares.
// Typed against the wire contract's read shapes, as `made-up-api.ts` is;
// test side only.

import type {
  CredentialListResult,
  InvitationListResult,
  AccessGrant,
  AccessReadResult,
  OperationsReadResult,
} from '../../packages/core-wire/src/index.ts';

export const NATHAN = { personId: 'p-nathan', name: 'Nathan' };
export const MIA = { personId: 'p-mia', name: 'Mia' };
export const MERIDIAN = { clientId: 'c-meridian', name: 'Meridian Dental' };
export const HARBOUR = { clientId: 'c-harbour', name: 'Harbour Physio' };
const PRIYA = { personId: 'p-priya', name: 'Priya Shah' };

const grant = (id: string, key: string, client: string | null = null): AccessGrant => {
  const [collection = '', action = 'read'] = key.split(':');
  const scope = { kind: client === null ? 'business' : 'party', id: client } as const;
  return { grantId: `g-${id}`, collection, action: action as AccessGrant['action'], scope };
};

const withPreview = (grants: readonly AccessGrant[]) => ({
  grants,
  // None of the made-up keys is a money key, so none asks the step-up (C59).
  permissions: grants.map(({ collection, action, scope }) => ({
    collection,
    action,
    scope,
    stepUp: false,
  })),
});

// Settings > Access (C32): two on the team, one client contact, one agent.
export const ACCESS: AccessReadResult = {
  ok: true,
  team: [
    {
      ...NATHAN,
      ...withPreview([grant('1', 'access:manage'), grant('2', 'settings:manage')]),
    },
    {
      ...MIA,
      ...withPreview([grant('3', 'task:write', MERIDIAN.clientId), grant('4', 'report:read')]),
    },
  ],
  clients: [{ ...PRIYA, ...withPreview([grant('5', 'review:comment', MERIDIAN.clientId)]) }],
  agents: [
    {
      agentActorId: 'a-reports',
      delegationId: 'd-reports',
      purpose: 'Weekly report drafts',
      person: MIA,
      expiresAt: '2026-10-10T00:00:00.000Z',
      heldToRun: false,
      permissions: [
        { collection: 'report', action: 'write', scope: { kind: 'record', id: 'r-1' } },
      ],
    },
  ],
  clientRecords: [MERIDIAN, HARBOUR],
  // C60: a client that handles health information, and one with nothing switched on.
  clientPrivacy: [MERIDIAN, HARBOUR].map(({ clientId }) => ({
    clientId,
    modelEgress: false,
    providers: [],
    handlesHealth: clientId === HARBOUR.clientId,
    noAgentEdits: false,
  })),
};

// Settings > Telemetry (C34): each of the four service states and a source switched off.
export const OPERATIONS: OperationsReadResult = {
  ok: true,
  unattended: [],
  privacyIncidents: [],
  breachRunbook: null,
  serviceHealth: {
    checkedAt: '2026-09-26T00:05:00.000Z',
    sources: [
      { source: 'watcher', state: 'read', fault: null },
      { source: 'error-sink', state: 'read', fault: null },
      { source: 'tracing', state: 'off', fault: null },
    ],
    services: [
      {
        source: 'watcher',
        name: 'api',
        state: 'healthy',
        lastObservedAt: '2026-09-26T00:04:30.000Z',
      },
      {
        source: 'watcher',
        name: 'worker',
        state: 'stale',
        lastObservedAt: '2026-09-25T21:10:00.000Z',
      },
      {
        source: 'error-sink',
        name: 'mail relay',
        state: 'service-failure',
        lastObservedAt: '2026-09-26T00:01:00.000Z',
      },
      { source: 'watcher', name: 'backups', state: 'never-observed', lastObservedAt: null },
    ],
  },
};

/** Two team invitations: one pending and sent, one revoked before it was sent (C39-T). */
export const INVITATIONS: InvitationListResult = {
  ok: true,
  invitations: [
    {
      invitationId: 'i-ivy',
      name: 'Ivy',
      address: 'ivy@example.test',
      role: 'member',
      state: 'pending',
      createdAt: '2026-09-28T01:00:00.000Z',
      sentAt: '2026-09-28T01:00:05.000Z',
      expiresAt: '2026-10-05T01:00:00.000Z',
    },
    {
      invitationId: 'i-rex',
      name: 'Rex',
      address: 'rex@example.test',
      role: 'admin',
      state: 'revoked',
      createdAt: '2026-09-27T01:00:00.000Z',
      sentAt: null,
      expiresAt: '2026-10-04T01:00:00.000Z',
    },
  ],
};

/** One live task-only agent credential Mia made, listed for revoking (#1837). */
export const CREDENTIALS: CredentialListResult = {
  ok: true,
  credentials: [
    {
      credentialId: 'cr-mia-1',
      purpose: 'Morning triage',
      scope: [{ collection: 'task', action: 'read' }],
      issuedAt: '2026-09-28T02:00:00.000Z',
      expiresAt: '2026-10-28T02:00:00.000Z',
      person: MIA,
    },
  ],
};

/** Settings ▸ Access's reads: who may do what, the invitations, the agent credentials. */
export const ACCESS_READS: {
  readonly 'access.read': AccessReadResult;
  readonly 'invitation.list': InvitationListResult;
  readonly 'credential.list': CredentialListResult;
} = { 'access.read': ACCESS, 'invitation.list': INVITATIONS, 'credential.list': CREDENTIALS };
