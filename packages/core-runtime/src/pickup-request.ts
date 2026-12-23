// SPDX-License-Identifier: AGPL-3.0-only
//
// What a pickup is asked with (`pickup.ts`), by an agent or a person, which its authority checks
// (`pickup-authority.ts`) read as well.

interface PickupCommon {
  readonly reservationId: string;
  /** The person whose approval is the recorded work authorisation. Named by the decision, not by the claimant. */
  readonly authorisedByPersonId: string;
  readonly collection: string;
  readonly leaseSeconds: number;
}

export interface AgentPickupRequest extends PickupCommon {
  readonly claimant: 'agent';
  readonly agentActorId: string;
  /** The approving person's acting identity. The delegation's ceiling is their live grants. */
  readonly mintedByActorId: string;
  /** The launch's delegation it was sent under: the pickup's is that one's child (#2178). */
  readonly launchDelegationId?: string;
}

export interface PersonPickupRequest extends PickupCommon {
  readonly claimant: 'person';
  /** The verified session's person and actor, never a body field. */
  readonly personId: string;
  readonly actorId: string;
}

export type PickupRequest = AgentPickupRequest | PersonPickupRequest;
