// SPDX-License-Identifier: AGPL-3.0-only
//
// S0-5: the gate before the first real client data and the first client invite.
//
// Built, and no longer held here: the readiness check and its refusals, the
// gate coverage and the mode (`s0-5-readiness.test.ts`, `s0-5-gate-decision.test.ts`,
// `s0-5-effect-classes.test.ts`), the gate's own commands with operator only,
// and the closing lines: the Cloudflare credential rolled and the dated
// training line (the privacy opt-in is gone, #2713), and item 3's privacy-request procedure line
// (`s0-5-gate-commands.test.ts`). Four placeholders went for a real test each:
//   - isolation: `s0-5-isolation.test.ts`, its four `S0-5 isolation` cases;
//   - the shut gate refuses the share grant: `s0-5-share-grant.test.ts`,
//     `MP-4-10 gate refusal`;
//   - a share enrols no one: `s0-5-share-grant.test.ts`, `S0-5 share grant
//     enrols no one: a share grant lets the client's existing person open the task`;
//   - the privacy procedure's backup leg: `c81-privacy-backup-leg.test.ts`,
//     `C81 manual privacy runbook: a backup restored from before the erasure`.
// What is left waits on staging or the owner's evidence; each says so. The
// step-up sweep is proved here (`s0-5-step-up-sweep.test.ts`) and stays held
// until the same sweep has run on staging.

import { it } from 'vitest';

it.todo(
  "S0-5 session gate: the gate stays shut until C58's session limit and revocation tests are green on staging (LEANS-ON staging)",
);
it.todo('S0-5 step-up sweep: the gate stays shut until the step-up sweep holds (LEANS-ON staging)');
it.todo(
  'S0-5 scan finding closure: every blocker and major is fixed; only a minor may be accepted, with its impact, a compensating control and an expiry (LEANS-ON staging)',
);
it.todo(
  "S0-5 phone alert delivered: a watched staging service stopped on purpose reaches the owner's subscribed phone (LEANS-ON staging and the owner's evidence)",
);
