// SPDX-License-Identifier: AGPL-3.0-only
//
// What the readers of record_links reads (#2673) share: their types, the
// table's name, and small reads of the parser's JSON trees.

/** A read of record_links that can return an ended link: where, and why. */
export interface KeptRead {
  readonly at: string;
  readonly why: string;
}

/** Reads a repository file, for the constants a query imports; undefined when there is none. */
export type ReadFile = (path: string) => string | undefined;

/** A finding at a byte offset of the SQL being judged. */
export type Found = (byte: number, why: string) => void;

export type Tree = Readonly<Record<string, unknown>>;

export const TABLE = 'record_links';
/** The name a sketch gives a part it cannot resolve (record-link-strings.ts). */
export const PART = '__part';
export const NAMES_TABLE: RegExp = /\brecord_links\b/iu;

export const isTree = (value: unknown): value is Tree =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
export const child = (node: unknown, key: string): Tree | undefined => {
  const value = isTree(node) ? node[key] : undefined;
  return isTree(value) ? value : undefined;
};
export const list = (node: unknown, key: string): readonly unknown[] => {
  const value = isTree(node) ? node[key] : undefined;
  return Array.isArray(value) ? value : [];
};
export const text = (node: unknown, key: string): string | undefined => {
  const value = isTree(node) ? node[key] : undefined;
  return typeof value === 'string' ? value : undefined;
};
export const location = (node: unknown): number => {
  const value = isTree(node) ? node['location'] : undefined;
  return typeof value === 'number' ? value : 0;
};
/** The words of a dotted name (`l.ended_at`, an operator's name); undefined with a `*`. */
export const words = (items: readonly unknown[]): readonly string[] | undefined => {
  const all = items.map((item) => text(child(item, 'String'), 'sval'));
  return all.every((word) => word !== undefined) ? (all as string[]) : undefined;
};

/** The character offset of a byte offset the parser or scanner gave. */
export const charOffset = (sql: string, byte: number): number =>
  Buffer.from(sql, 'utf8').subarray(0, byte).toString('utf8').length;

/** The 1-based line of a character offset. */
export const lineOf = (source: string, offset: number): number =>
  source.slice(0, offset).split('\n').length;
