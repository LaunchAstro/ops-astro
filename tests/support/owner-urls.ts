// SPDX-License-Identifier: AGPL-3.0-only
//
// Where each throwaway database's owner connects, by the database's name, so a
// fixture holding only the application's transaction can reach it
// (`as-owner.ts`). A suite may run on a server of its own, which no setting names.
//
// Apart from the harness, so a file that takes only a fixture's helper does not
// reach the harness and count as a database suite (named-suite-manifest.test.ts).

export const OWNER_URLS: Map<string, string> = new Map();

/**
 * The server the harness (`fresh-database.ts`) creates its throwaway databases on.
 *
 * `DATABASE_ADMIN_URL` first, because creating a database and a login role is
 * the owner's work and the local contract gives `DATABASE_URL` to the runtime
 * role `app`, which owns nothing and may not create. `DATABASE_URL` is the
 * fallback for an arrangement where one URL is both.
 */
export function databaseUrlFromEnvironment(): string | undefined {
  const url = process.env['DATABASE_ADMIN_URL'] ?? process.env['DATABASE_URL'];
  return url === undefined || url === '' ? undefined : url;
}
