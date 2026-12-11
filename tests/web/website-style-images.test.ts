// SPDX-License-Identifier: AGPL-3.0-only
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { WEBSITE_STYLE_IMAGES } from '../../apps/web/src/screens/website-onboarding/style-images.ts';

it('serves the three pinned generic pictures and keeps both unapproved styles as text', () => {
  const approved = {
    'bold-energetic': 'd65a2d41182a403f7f8a37153bedf0cb144497935b94ab3632b45caa742207b0',
    'earthy-natural': '0fcba72dafe57badc5a15555b6dae59594996a5395ab6e028d9e0fd75f968ca5',
    'premium-refined': '0d83237b3bd4e6b260d7ce7cd2c07311ae95046c388916592af5b45d671fc745',
  };
  for (const [style, digest] of Object.entries(approved)) {
    expect(WEBSITE_STYLE_IMAGES[style]).toBe(`/website-styles/${style}.jpg`);
    const bytes = readFileSync(
      new URL(`../../packages/ui/assets/website-styles/${style}.jpg`, import.meta.url),
    );
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(digest);
  }
  expect(WEBSITE_STYLE_IMAGES['clean-minimal']).toBeNull();
  expect(WEBSITE_STYLE_IMAGES['warm-friendly']).toBeNull();
});
