// SPDX-License-Identifier: AGPL-3.0-only
//
// S0-5: the Docs commands' data effects (#2493), spread into `COMMAND_EFFECTS`. A folder and a page
// version hold the task an agent wrote them under (#2524), and a page sits in a folder, so each docs
// table is `client` data (ADR 0014) and a docs write is `client-data`; the reads write nothing.

import type { CommandName } from './command-names.ts';
import { client, writing, type DataEffects } from './data-effects-types.ts';
import { READ } from './data-effects-shapes.ts';

export const DOCS_EFFECTS: {
  readonly [Name in Extract<CommandName, `docs.${string}`>]: DataEffects;
} = {
  'docs.create_folder': writing(client('docs_folders')),
  'docs.create_page': writing(client('docs_pages', 'docs_page_versions')),
  'docs.update_page': writing(client('docs_pages', 'docs_page_versions')),
  'docs.rename_folder': writing(client('docs_folders')),
  'docs.move_folder': writing(client('docs_folders')),
  'docs.tree': READ,
  'docs.page': READ,
};
