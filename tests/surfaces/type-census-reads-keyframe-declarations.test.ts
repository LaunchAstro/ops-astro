// SPDX-License-Identifier: AGPL-3.0-only
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, it } from 'vitest';

const scratch = mkdtempSync(join(tmpdir(), 'census-keyframes-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function census(css: string) {
  const sheet = join(scratch, 'animation.css');
  writeFileSync(sheet, css);
  return spawnSync(process.execPath, ['scripts/type-census.mjs', '--css', sheet, '--json'], {
    encoding: 'utf8',
  });
}

it.each([
  ['ordinary', '@keyframes grow { to { font-size: 99px } }'],
  ['vendor', '@-webkit-keyframes grow { to { font-size: 99px } }'],
  ['escaped name', String.raw`@key\66rames grow { to { font-size: 99px } }`],
  ['escaped property', String.raw`@keyframes grow { to { f\6f nt-size: 99px } }`],
  ['escaped condition', String.raw`@m\65 dia all { @keyframes grow { to { font-size: 99px } } }`],
])('refuses off-scale text in %s keyframes', (_name, css) => {
  const result = census(css);
  expect(result.status, result.stderr).toBe(1);
  expect(result.stdout).toContain('font-size: 99px');
});

it.each(['important', 'IMPORTANT', String.raw`impor\74 ant`, String.raw`\69mportant`])(
  'ignores the %s priority in keyframes but checks the ordinary declaration beside it',
  (priority) => {
    const ignored = census(`@keyframes grow { to { font-size: 99px !${priority} } }`);
    expect(ignored.status, ignored.stderr).toBe(0);
    const applied = census(
      `@keyframes grow { to { font-size: 99px; font-size: 14px !${priority} } }`,
    );
    expect(applied.status, applied.stderr).toBe(1);
    expect(applied.stdout).toContain('font-size: 99px');
    expect(applied.stdout).not.toContain('font-size: 14px');
  },
);

it('keeps important declarations outside keyframes', () => {
  const result = census(String.raw`.text { font-size: 99px !impor\74 ant }`);
  expect(result.status, result.stderr).toBe(1);
  expect(result.stdout).toContain('font-size: 99px');
});

it('keeps a declared exception on the frame that needs it', () => {
  const result = census(
    '@keyframes grow { to { /* type-exception DR-6: measured animated figure */ font-size: 99px } }',
  );
  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout).exceptions).toEqual([
    expect.objectContaining({ selector: 'to', ruling: 'DR-6', overrides: ['font-size: 99px'] }),
  ]);
});

it('does not treat unknown at-rules ending in keyframes as animations', () => {
  const result = census('@not-keyframes grow { to { font-size: 99px } }');
  expect(result.status, result.stderr).toBe(0);
});

it.each([
  ['keyframe', '@keyframes grow { to { font-size: 99px !importan } }'],
  ['style rule', '.text { font-size: 99px !foo }'],
])('reports an invalid priority in a %s', (_name, css) => {
  const result = census(css);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('animation.css:1: invalid priority');
});

it.each([
  ['selector', '.text[ { font-size:99px }'],
  ['declaration', '.text { broken; font-size:99px }'],
  ['rule', 'broken; .text { font-size:99px }'],
])('reports a CSS parse failure in a %s', (_name, css) => {
  const result = census(css);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('animation.css:1:');
});

it.each(['IMPORTANT', String.raw`\69mportant`])(
  'retains an ordinary %s declaration ahead of a later scale style',
  (priority) => {
    const result = census(`.text { font:900 99px serif !${priority}; font:var(--type-body);
      letter-spacing:var(--type-body-tracking); text-transform:var(--type-body-case) }`);
    expect(result.status).toBe(1);
    expect(result.stdout).toContain('900 99px serif');
  },
);

it('refuses a keyframe exception that names no ruling', () => {
  const result = census('@keyframes grow { to { /* type-exception: bigger */ font-size:99px } }');
  expect(result.status).toBe(1);
  expect(result.stdout).toContain('exception marker names no ruling');
});
