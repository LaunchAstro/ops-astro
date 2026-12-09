// SPDX-License-Identifier: AGPL-3.0-only
//
// The brand voice migration's field rows are generated (#2715): migration
// `20261208235500_brand_voice_record` lists one `(key, label)` row per field of the type, and
// this holds that list to `brandVoiceFields()`, the questionnaire version then every v5
// question code with its prompt, in order. A question added, dropped, renamed or reworded in
// the definition without the migration, or a row edited by hand, fails here. No database.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { brandVoiceFields } from '../../packages/core-records/src/voice/brand-voice-type.ts';
import { VOICE_V5 } from '../../packages/core-records/src/voice/index.ts';

const MIGRATION = resolve(
  import.meta.dirname,
  '../../migrations/20261208235500_brand_voice_record.sql',
);

/** Every `('key', 'label')` row of the migration's values list, quotes undone. */
function migrationRows(): readonly { readonly key: string; readonly label: string }[] {
  const sql = readFileSync(MIGRATION, 'utf8');
  const list = sql.slice(sql.indexOf('cross join (values'), sql.indexOf(') as f (key, label)'));
  const row = /\(\s*'((?:[^']|'')*)'\s*,\s*'((?:[^']|'')*)'\s*\)/gu;
  return [...list.matchAll(row)].map((match) => ({
    key: (match[1] ?? '').replaceAll("''", "'"),
    label: (match[2] ?? '').replaceAll("''", "'"),
  }));
}

describe("the brand voice migration's generated field rows", () => {
  it('are the questionnaire version and every v5 question code with its prompt, in order, and nothing else', () => {
    const rows = migrationRows();
    expect(rows).toHaveLength(VOICE_V5.questions.length + 1);
    expect(rows).toStrictEqual(brandVoiceFields(VOICE_V5));
    expect(rows.slice(1).map((one) => one.key)).toStrictEqual(
      VOICE_V5.questions.map((question) => question.code),
    );
  });
});
