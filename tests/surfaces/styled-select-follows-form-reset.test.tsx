// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
import { act } from 'react';
import { expect, it } from 'vitest';
import { StyledSelect } from '../../packages/ui/src/kit/styled-select.tsx';
import { mount } from './mount.tsx';

it('the visible choice follows a form reset even when the form stops propagation', async () => {
  const changes: string[] = [];
  const view = await mount(
    <form onReset={(event) => event.stopPropagation()}>
      <StyledSelect
        aria-label="Choice"
        name="choice"
        defaultValue="a"
        onChange={(event) => changes.push(event.target.value)}
      >
        <option value="a">Ada</option>
        <option value="b">Bea</option>
      </StyledSelect>
    </form>,
  );
  await view.click('button');
  await view.click('[role=option]:nth-child(2)');
  expect(view.find('button')?.textContent).toBe('Bea');
  const form = view.find('form');
  if (!(form instanceof HTMLFormElement)) throw new Error('Missing form');
  expect(form.querySelector('select')?.value).toBe('b');
  expect(new FormData(form).get('choice')).toBe('b');
  await act(async () => {
    form.reset();
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
  });
  expect(form.querySelector('select')?.value).toBe('a');
  expect(new FormData(form).get('choice')).toBe('a');
  expect(view.find('button')?.textContent).toBe('Ada');
  expect(changes).toEqual(['b']);
  await view.unmount();
});
