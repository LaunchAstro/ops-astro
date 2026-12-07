// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// The Tasks list's folded groups are one choice per person and tab: the page
// and the dock can both draw Tasks under the same sign-in, and a fold in one
// is never undone by the other's older copy.

import { afterEach, expect, it } from 'vitest';
import type { ReactElement } from 'react';
import { useCollapsedGroups } from '../../apps/web/src/screens/projects/collapsed-groups.ts';
import { mount, type Mounted } from './mount.tsx';

const held = new Map<string, string>();
const storage = {
  getItem: (key: string) => held.get(key) ?? null,
  setItem: (key: string, value: string) => void held.set(key, value),
  removeItem: (key: string) => void held.delete(key),
};

function View(props: { readonly name: string }): ReactElement {
  const { collapsed, toggle } = useCollapsedGroups('alpha:ada:0', storage);
  return (
    <div data-view={props.name}>
      <output>{[...collapsed].toSorted().join(',')}</output>
      {['Active', 'On hold'].map((group) => (
        <button key={group} type="button" data-fold={group} onClick={() => toggle(group)}>
          {group}
        </button>
      ))}
    </div>
  );
}

let views: Mounted | undefined;
afterEach(async () => {
  await views?.unmount();
  views = undefined;
  held.clear();
});

const shown = (name: string): string =>
  views?.find(`[data-view="${name}"] output`)?.textContent ?? '';

it('a fold in one view is kept when the other folds next, and both views show both', async () => {
  views = await mount(
    <>
      <View name="page" />
      <View name="dock" />
    </>,
  );
  await views.click('[data-view="page"] [data-fold="Active"]');
  await views.click('[data-view="dock"] [data-fold="On hold"]');
  expect(shown('page')).toBe('Active,Complete,On hold');
  expect(shown('dock')).toBe('Active,Complete,On hold');
  await views.unmount();
  views = await mount(<View name="again" />);
  expect(shown('again')).toBe('Active,Complete,On hold');
});
