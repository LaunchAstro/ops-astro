// SPDX-License-Identifier: AGPL-3.0-only
//
// Staff admitted by an operator, the command. The decisions are in
// `add-staff.ts`; this file runs them (deploy/production/README.md, "Staff
// without an invitation").
//
//   node scripts/ops/add-staff.mjs admit --business-key <key> --name <name> \
//     --email <address> --granted-by-person <person id> [--dry-run]
//   node scripts/ops/add-staff.mjs reconcile --business-key <key> \
//     --email <address> --subject <sign-in id> --granted-by-person <person id> [--dry-run]
//
// With PRODUCTION_PROJECT_REF, STAGING_PROJECT_REF, DATABASE_ADMIN_URL and
// DATABASE_URL (TLS required), GOTRUE_URL and SUPABASE_SERVICE_KEY set. An
// admission's password arrives in STAFF_PASSWORD from custody: read once and
// removed from this process's environment before anything else runs, never an
// argument and never printed. Exit 0 when done, 1 when refused or stopped; a
// rerun with the same line resumes.

import { runAddStaff } from './add-staff.ts';

const password = process.env.STAFF_PASSWORD ?? '';
delete process.env.STAFF_PASSWORD;

const { status, lines } = await runAddStaff(process.env, process.argv.slice(2), {
  password: () => password,
});
for (const line of lines) {
  if (status === 0) console.log(line);
  else console.error(line);
}
process.exitCode = status;
