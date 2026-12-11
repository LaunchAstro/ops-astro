// SPDX-License-Identifier: AGPL-3.0-only
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { launchChromium } from '../support/chromium.ts';

it.each([
  ['escaped frame', 'font-size: 99px; font-weight: 900; letter-spacing: 9px', '99px', 1],
  ['ignored priority', String.raw`font-size: 99px !impor\74 ant`, '14px', 0],
  [
    'priority beside applied text',
    String.raw`font-size: 99px; font-size: 14px !impor\74 ant`,
    '99px',
    1,
  ],
] as const)('judges %s as Chromium applies it', async (name, declaration, expectedSize, status) => {
  const scratch = mkdtempSync(join(tmpdir(), 'census-browser-'));
  const browser = await launchChromium({ headless: true });
  try {
    const page = await browser.newPage();
    await page.route('**/*', (route) => route.abort());
    const frames = String.raw`@key\66rames grow { to { ${declaration} } }`;
    await page.setContent(`<style>${frames}</style><p>Animated text</p>`);
    await page.locator('p').evaluate((element) => {
      element.style.cssText = 'font-size:14px; animation:grow 1s both';
      for (const animation of element.getAnimations()) animation.finish();
    });
    expect(
      await page.locator('p').evaluate((element) => getComputedStyle(element).fontSize),
      name,
    ).toBe(expectedSize);
    if (name === 'escaped frame') {
      expect(
        await page.locator('p').evaluate((element) => getComputedStyle(element).fontWeight),
      ).toBe('900');
      expect(
        await page.locator('p').evaluate((element) => getComputedStyle(element).letterSpacing),
      ).toBe('9px');
    }
    const sheet = join(scratch, 'animation.css');
    writeFileSync(sheet, frames);
    const result = spawnSync(process.execPath, ['scripts/type-census.mjs', '--css', sheet], {
      encoding: 'utf8',
    });
    expect(result.status, `${name}: ${result.stderr}`).toBe(status);
    if (name === 'escaped frame') {
      expect(result.stderr).toContain('font-size: 99px');
      expect(result.stderr).toContain('font-weight: 900');
      expect(result.stderr).toContain('letter-spacing: 9px');
    }
  } finally {
    await browser.close();
    rmSync(scratch, { recursive: true, force: true });
  }
});
