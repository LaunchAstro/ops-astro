// SPDX-License-Identifier: AGPL-3.0-only
//
// The installation's test mark (`ops.installation.test_only`, #319), as the
// first-client gate reads it beside `public.first_client_readiness()`, in the
// command envelope and in custody. Only the database's owner writes it
// (`scripts/ops/test-mark.ts`).

/**
 * SQL, true only where the installation carries the mark. No row, or a
 * database from before the column, reads false, so the gate stays shut there.
 */
export const TEST_ONLY: string = `coalesce(
     (select (to_jsonb(own) ->> 'test_only')::boolean from ops.installation own), false)`;
