// SPDX-License-Identifier: AGPL-3.0-only
import { databaseUrlFromEnvironment } from './fresh-database.ts';

export function migrationTestServer(): Promise<string | undefined> {
  return Promise.resolve(databaseUrlFromEnvironment());
}
