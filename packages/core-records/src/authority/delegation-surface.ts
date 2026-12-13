// SPDX-License-Identifier: AGPL-3.0-only
// The delegation names exposed by the records package, including its shared ceiling predicate.

export { withinCeiling as withinDelegationCeiling } from './delegation-keys.ts';
export {
  checkDelegatedAuthority,
  delegatingSubjects,
  isLaunchDelegation,
  DELEGATION_STANDS,
  DELEGATION_STANDS_AT_CHECK,
  delegationStandsAt,
  digestOf,
  mintChildDelegation,
  mintPickupChild,
  mintDelegation,
  parentStanding,
  resolveDelegation,
  resolveHistoricalDelegation,
  resolveLiveById,
  resolveNarrowedDelegation,
  resolveSettledByLease,
  revokeDelegation,
  settleDelegation,
  type ChildMintRequest,
  type Delegation,
  type DelegationRefusalCode,
  type MintedDelegation,
  type PurposeScope,
} from './delegations.ts';
