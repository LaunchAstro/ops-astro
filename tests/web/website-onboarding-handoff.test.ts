// SPDX-License-Identifier: AGPL-3.0-only
//
// The exported fixture uses the website handoff reader's envelope and labelled split-shift rows.
// With WEBSITE_HANDOFF_READER set it also runs the pinned voice app's actual Python reader.

import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { websiteExport } from '../../apps/web/src/screens/website-onboarding/model.ts';
import { WEBSITE_V1 } from '../../packages/core-records/src/voice/website-definition.ts';
import type { VoiceAnswers } from '../../packages/core-records/src/voice/rules.ts';

const code = (source: string): string =>
  WEBSITE_V1.questions.find((q) => q.sourceId === source)!.code;
const answers: VoiceAnswers = {
  [code('w-facts-hours-mon')]: {
    main: ['Opens: 8:30am\nCloses: 12pm', 'Opens: 1pm\nCloses: 5pm'],
    followup: '',
    note: 'Main location',
  },
  [code('w-link-logo')]: { main: 'https://harbour.sharepoint.com/logo', followup: '', note: '' },
};
const exported = () => websiteExport(WEBSITE_V1.version, '2026-12-10T08:00:00Z', answers);

it('downloads the instrument, released version, saved time and question-code answers unchanged', () => {
  expect(JSON.parse(JSON.stringify(exported()))).toEqual({
    instrument: 'website',
    version: WEBSITE_V1.version,
    saved_at: '2026-12-10T08:00:00Z',
    answers,
  });
});

const reader = process.env['WEBSITE_HANDOFF_READER'];
describe.skipIf(reader === undefined)('the voice app website handoff reader', () => {
  it('parses the downloaded fixture and reads both shifts and the SharePoint link', () => {
    const python = `import importlib.util, json, pathlib, sys
spec = importlib.util.spec_from_file_location('website_handoff', sys.argv[1])
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
reader = module.Answers(module.Bank(pathlib.Path(sys.argv[2])), json.load(sys.stdin), module.Issues())
print(json.dumps({'rows': reader.rows('w-facts-hours-mon'), 'logo': reader.main('w-link-logo'), 'saved_at': reader.exported_at}))`;
    const parsed: unknown = JSON.parse(
      execFileSync(
        'python3',
        [
          '-c',
          python,
          reader!,
          resolve('packages/core-records/src/voice/website-onboarding-v1.json'),
        ],
        { input: JSON.stringify(exported()), encoding: 'utf8' },
      ),
    );
    expect(parsed).toEqual({
      rows: [
        { Opens: '8:30am', Closes: '12pm' },
        { Opens: '1pm', Closes: '5pm' },
      ],
      logo: 'https://harbour.sharepoint.com/logo',
      saved_at: '2026-12-10T08:00:00Z',
    });
  });
});
