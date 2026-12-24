// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import { expect, it } from 'vitest';
import { TeamPanel } from '../../packages/ui/src/surfaces/Team.tsx';
import { mount } from './mount.tsx';
import { LAUNCH, next, props } from './team-fixture.tsx';

it('Team shows updated reaction counts on the right message without moving focus', async () => {
  const panel = props({ groups: [LAUNCH] });
  const m = await mount(<TeamPanel {...panel} />);
  const composer = m.host.querySelector<HTMLInputElement>('.tmc__conv .composer input');
  if (!composer) throw new Error('Missing group composer');
  composer.focus();

  const update = (count: number) => {
    const reactions = [{ emoji: '❤️', count, mine: count === 2 }];
    const messages = LAUNCH.messages.map((msg) => (msg.id === 'g1' ? { ...msg, reactions } : msg));
    return m.render(<TeamPanel {...next(panel, { groups: [{ ...LAUNCH, messages }] })} />);
  };

  const root = '.tmc__conv [data-message="g1"]';
  await update(1);
  expect(m.find(`${root} [aria-label="Heart: 1"]`)?.textContent).toBe('❤️ 1');
  await update(2);
  expect(m.find(`${root} [aria-label="Heart: 2"]`)?.textContent).toBe('❤️ 2');
  expect(m.all('.tmc__conv [aria-label^="Heart:"]')).toHaveLength(1);
  expect(m.find(`${root} :is(button, [role="button"], [tabindex])`)).toBeNull();
  expect(document.activeElement).toBe(composer);

  await m.render(<TeamPanel {...panel} />);
  expect(m.find('.tmc__conv [aria-label^="Heart:"]')).toBeNull();
  expect(panel.calls.groups).toEqual([]);
});
