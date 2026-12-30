// SPDX-License-Identifier: AGPL-3.0-only
//
// Identity's sign-in records: agent and person logins, attempts, quotas, standing,
// assurance, second factors and seen sessions. The other packages reach them
// through the package index, which re-exports this file whole.

export {
  EXPIRED_FIXES,
  NO_AGENT_FIXES,
  resolveAgentLogin,
  type AgentSession,
} from './agent-login.ts';
export { recordAuthenticationAttempt, recordBodyRefusal } from './authentication-attempts.ts';
export {
  admitQuota,
  createQuotaGate,
  holdQuotaSlot,
  mediaUploadLimits,
  pageSizes,
} from './quota.ts';
export { QUOTAS, withQuotaScope } from './quota.ts';
export type { QuotaLimits, QuotaOptions, QuotaRefusal } from './quota.ts';
export {
  ENDED_FIXES,
  NO_MEMBERSHIP_FIXES,
  standsOnShares,
  standingOf,
  resolveLogin,
  sessionEndedSince,
  withSession,
  type SecondFactorRule,
  type Session,
  type VerifiedSubject,
} from './login-resolution.ts';
export { accessEndedSince, noMembership } from './access-ended.ts';
export { normaliseIdentifier } from './identifier-resolution.ts';
export { withStanding } from './standing.ts';
export {
  madeByVerifier,
  NO_ASSURANCE,
  SESSION_ABSOLUTE_SECONDS,
  SESSION_IDLE_SECONDS,
  SIGN_IN_CLOCK_SKEW_SECONDS,
  verifiedSubject,
  type Assurance,
  type AssuranceLevel,
} from './verified-subject.ts';
export {
  endProvisionalSession,
  findSignInBusiness,
  SIGN_IN_ROLE,
  type ProvisionalEnding,
  type SignInFound,
  type SignInLookup,
} from './sign-in.ts';
export {
  factorDigest,
  liveFactor,
  lockLoginFactors,
  loginHasVerifiedFactor,
  loginVerifiedFactors,
  recordFactorEnrolled,
  recordFactorRemoved,
  recordFactorVerified,
  type FactorStatus,
  type SecondFactor,
} from './second-factor.ts';
export {
  endOtherSeenSessions,
  endSeenSessions,
  endProviderSession,
  endOwnSession,
  listSeenSessions,
  openResetWindow,
  resetHasRoom,
  sessionEnded,
  sessionEndedHeld,
  settleResetWindow,
  waitForNextSecond,
  type SeenSession,
  type SessionEndReason,
} from './sessions.ts';
export { providerTimeTrusted } from './reset-settle.ts';
export { holdEnding, holdSubjectEnding, sessionKey, subjectKey } from './ending-keys.ts';
export {
  adopt,
  digestOf,
  endRenewal,
  forgetRenewal,
  holdRenewal,
  keepVerified,
  recordInput,
  rotate,
  type Renewal,
} from './renewals.ts';
export { endedIdle, idleEnded } from './renewal-endings.ts';
export {
  createRenewalSealer,
  renewalKeyFrom,
  type RenewalSealer,
  type SealedField,
} from './renewal-sealing.ts';
