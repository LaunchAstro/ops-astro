// SPDX-License-Identifier: AGPL-3.0-only

/** One live client in the CRM board, including leads for the Leads tab. */
export interface ClientBoardRow {
  readonly clientId: string;
  readonly name: string;
  readonly industry: string | null;
  readonly lifecycle: string | null;
  readonly type: string | null;
  readonly mainContact: string | null;
  /** Where the client came from, as its Source field says. */
  readonly source: string | null;
  /** The ad campaign of the first enquiry that named one; a stranger's words. */
  readonly campaign: string | null;
  readonly tags: readonly string[];
  readonly services: readonly string[];
  readonly monthlyValue: number | null;
  /** Open tasks the caller may read. */
  readonly open: number;
  readonly createdAt: string;
}

export interface ClientBoardResult {
  readonly ok: true;
  readonly clients: readonly ClientBoardRow[];
}
