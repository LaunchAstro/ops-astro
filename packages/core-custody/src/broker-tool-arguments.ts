// SPDX-License-Identifier: AGPL-3.0-only
import { declarationOf } from '../../core-wire/src/index.ts';
import { docsBodyOf, docsNameOf, docsTitleOf, isUuid } from '../../core-records/src/index.ts';

type Check = (value: unknown) => boolean;
interface Schema {
  readonly required: Readonly<Record<string, Check>>;
  readonly optional?: Readonly<Record<string, Check>>;
}
const text: Check = (value) =>
  typeof value === 'string' && value.length > 0 && value.length <= 4096;
const id: Check = (value) => typeof value === 'string' && isUuid(value);
const parent: Check = (value) => value === null || id(value);
const folderName: Check = (value) => docsNameOf(value) !== undefined;
const title: Check = (value) => docsTitleOf(value) !== undefined;
const body: Check = (value) => docsBodyOf(value) !== undefined;
const version: Check = (value) =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
const correction = Object.fromEntries(
  Object.keys(declarationOf('live_correction.request').operands ?? {}).map((key) => [key, text]),
);
const SCHEMAS: ReadonlyMap<string, Schema> = new Map([
  ['task.read', { required: { taskId: text } }],
  ['live_correction.request', { required: correction }],
  ['docs.tree', { required: {} }],
  ['docs.page', { required: { pageId: id } }],
  ['docs.create_folder', { required: { name: folderName }, optional: { parentId: parent } }],
  ['docs.create_page', { required: { folderId: id, title, body } }],
  [
    'docs.update_page',
    { required: { pageId: id, expectedVersion: version }, optional: { title, body, folderId: id } },
  ],
]);

export const toolKnown = (name: string): boolean => SCHEMAS.has(name);

/** Docs taskId and operationId belong to the worker, never the model. */
export function argumentsKept(name: string, args: Readonly<Record<string, unknown>>): boolean {
  const schema = SCHEMAS.get(name);
  if (schema === undefined) return false;
  if (
    !Object.entries(schema.required).every(
      ([key, check]) => Object.hasOwn(args, key) && check(args[key]),
    )
  )
    return false;
  if (
    !Object.entries(args).every(([key, value]) => {
      const check = Object.hasOwn(schema.required, key)
        ? schema.required[key]
        : schema.optional !== undefined && Object.hasOwn(schema.optional, key)
          ? schema.optional[key]
          : undefined;
      return check !== undefined && check(value);
    })
  )
    return false;
  return (
    name !== 'docs.update_page' ||
    ['title', 'body', 'folderId'].some((key) => Object.hasOwn(args, key))
  );
}
