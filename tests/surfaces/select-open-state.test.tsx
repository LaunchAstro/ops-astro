// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { Select } from '../../packages/ui/src/kit/controls-fields.tsx';
import { mount, type Mounted } from './mount.tsx';

const options = [
  { value: 'a', label: 'Ada' },
  { value: 'b', label: 'Bea' },
  { value: 'c', label: 'Cal' },
];
let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
});
async function key(name: string): Promise<void> {
  const trigger = mounted?.find('button');
  if (trigger === null || trigger === undefined) throw new Error('missing select');
  await act(() => {
    trigger.dispatchEvent(
      new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }),
    );
  });
}

function expectActive(label: string): void {
  const active = mounted?.find('[role=option].is-active');
  expect(active?.textContent).toBe(label);
  expect(mounted?.find('button')?.getAttribute('aria-activedescendant')).toBe(active?.id);
}

it.each([
  ['ArrowDown', 'Enter'],
  ['ArrowDown', 'click'],
  ['End', 'Enter'],
] as const)(
  '%s then a reorder keeps the highlighted choice for %s',
  async (navigation, gesture) => {
    const changed = vi.fn();
    mounted = await mount(
      <Select label="Assignee" options={options} value="b" onChange={changed} />,
    );
    await key('Enter');
    await key(navigation);
    expectActive('Cal');
    await mounted.render(
      <Select label="Assignee" options={options.toReversed()} value="b" onChange={changed} />,
    );
    expectActive('Cal');
    expect(mounted.find('[aria-selected=true]')?.textContent).toBe('Bea');
    if (gesture === 'click') await mounted.click('[role=option].is-active');
    else await key('Enter');
    expect(changed).toHaveBeenCalledExactlyOnceWith('c');
  },
);

it.each(['Home', 'a'])(
  '%s keeps its target when options move, then arrows skip disabled rows',
  async (keyName) => {
    const changed = vi.fn();
    mounted = await mount(
      <Select label="Assignee" options={options} value="c" onChange={changed} />,
    );
    await key('Enter');
    await key(keyName);
    expectActive('Ada');
    const reordered = options
      .toReversed()
      .map(({ value, label }) => ({ value, label, disabled: value === 'b' }));
    await mounted.render(
      <Select label="Assignee" options={reordered} value="c" onChange={changed} />,
    );
    expectActive('Ada');
    await key('ArrowUp');
    expectActive('Cal');
    await key(' ');
    expect(changed).toHaveBeenCalledExactlyOnceWith('c');
  },
);

it('walks from the highlighted row after a reorder and removal', async () => {
  const changed = vi.fn();
  mounted = await mount(<Select label="Assignee" options={options} value="b" onChange={changed} />);
  await mounted.click('button');
  await key('ArrowUp');
  expectActive('Ada');
  await mounted.render(
    <Select label="Assignee" options={options.toReversed()} value="b" onChange={changed} />,
  );
  expectActive('Ada');
  await mounted.render(
    <Select label="Assignee" options={options.slice(1)} value="b" onChange={changed} />,
  );
  expectActive('Cal');
  await key('ArrowUp');
  await key('Enter');
  expect(changed).toHaveBeenCalledExactlyOnceWith('b');
});

it('an external value change resets navigation while the menu is open', async () => {
  const changed = vi.fn();
  mounted = await mount(<Select label="Assignee" options={options} value="a" onChange={changed} />);
  await key('Enter');
  await key('ArrowDown');
  expectActive('Bea');
  await mounted.render(<Select label="Assignee" options={options} value="c" onChange={changed} />);
  expectActive('Cal');
  await key('Enter');
  expect(changed).toHaveBeenCalledExactlyOnceWith('c');
});

// Sol OW-104.1 correctness, retitled by what it proves; its body is Sol's.
it('a select disabled while open refuses option clicks', async () => {
  const changed = vi.fn();
  mounted = await mount(<Select label="Assignee" options={options} value="a" onChange={changed} />);
  await mounted.click('button');
  await mounted.render(
    <Select label="Assignee" options={options} value="a" onChange={changed} disabled />,
  );
  const option = mounted.find('[role="option"]:nth-child(2)');
  if (option instanceof HTMLElement)
    await act(() => {
      option.click();
    });
  expect(changed).not.toHaveBeenCalled();
});

// Sol OW-104.2 correctness, retitled by what it proves; its body is Sol's.
it('reopening a select starts at its externally updated value', async () => {
  const changed = vi.fn();
  mounted = await mount(<Select label="Assignee" options={options} value="a" onChange={changed} />);
  await mounted.render(<Select label="Assignee" options={options} value="c" onChange={changed} />);
  expect(mounted.find('button')?.textContent).toBe('Cal');
  await key('ArrowDown');
  await key('Enter');
  expect(changed).toHaveBeenCalledWith('c');
});

// Sol OW-104.2 correctness, retitled by what it proves; its body is Sol's.
it('replacing select options keeps an available keyboard choice', async () => {
  const changed = vi.fn();
  mounted = await mount(<Select label="Assignee" options={options} value="c" onChange={changed} />);
  await mounted.render(
    <Select label="Assignee" options={options.slice(0, 1)} value="a" onChange={changed} />,
  );
  await key('ArrowDown');
  await key('Enter');
  expect(changed).toHaveBeenCalledWith('a');
});

// Sol OW-104.3 correctness, retitled by what it proves; its body is Sol's.
it('Escape closes the select without reaching its host panel', async () => {
  const hostEscape = vi.fn();
  mounted = await mount(
    <div
      onKeyDown={(event) => {
        if (event.key === 'Escape') hostEscape();
      }}
    >
      <Select label="Assignee" options={options} value="a" onChange={() => {}} />
    </div>,
  );
  await mounted.click('button');
  await key('Escape');
  expect(mounted.find('[role="listbox"]')).toBeNull();
  expect(hostEscape).not.toHaveBeenCalled();
});
