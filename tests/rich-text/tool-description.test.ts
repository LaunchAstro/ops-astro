// SPDX-License-Identifier: AGPL-3.0-only
import { expect, it } from 'vitest';
import { toolDescription } from '../../packages/core-agent/src/tool-description.ts';

it.each(['task.create', 'task.update'])(
  'offers the v1 grammar on %s without changing its tool name',
  (name) => {
    const lines = toolDescription(name).split('\n');
    expect(lines).toHaveLength(3);
    expect(lines[0]).toBe(`The ${name} operation`);
    expect(lines[1]).toContain('Astro Markdown v1');
    expect(lines[1]).toContain('++underline++');
    expect(lines[2]).toContain('50,000');
    expect(lines[2]).toContain('unsupported markup stays literal text');
  },
);

it('leaves other operation descriptions intact', () => {
  expect(toolDescription('task.read')).toBe('The task.read operation');
});
