// SPDX-License-Identifier: AGPL-3.0-only
//
// Where each throwaway database's owner connects, by the database's name, so a
// fixture holding only the application's transaction can reach it
// (`as-owner.ts`). A suite may run on a server of its own, which no setting names.

export const OWNER_URLS: Map<string, string> = new Map();
