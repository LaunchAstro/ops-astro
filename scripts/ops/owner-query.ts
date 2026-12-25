// SPDX-License-Identifier: AGPL-3.0-only

/** The one call the made-up guard needs from the owner connection. */
export interface OwnerQuery {
  execute<Row>(text: string, parameters?: readonly unknown[]): Promise<readonly Row[]>;
}
