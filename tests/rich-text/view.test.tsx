// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import { expect, it } from 'vitest';
import { RichTextView } from '../../packages/ui/src/rich-text/RichTextView.tsx';
import { mount } from '../surfaces/mount.tsx';

it('draws the allowed prose with headings one level below the page title', async () => {
  const mounted = await mount(
    <RichTextView
      audience="team"
      source={
        '# Plan\n\n**Bold** *italic* ++underline++ `code`\nnext\n\n> Quote\n\n- First\n- Second\n\n1. One\n2. Two'
      }
    />,
  );
  try {
    expect(mounted.all('h1')).toHaveLength(0);
    expect(mounted.all('h2').map((el) => el.textContent)).toEqual(['Plan']);
    for (const tag of ['strong', 'em', 'u', 'code', 'br', 'blockquote', 'ul', 'ol']) {
      expect(mounted.all(tag), tag).toHaveLength(1);
    }
  } finally {
    await mounted.unmount();
  }
});

it('keeps allowed external links isolated and hides internal addresses from clients', async () => {
  const source =
    '[Site](https://example.com) [Email](mailto:hello@example.com) [Private](/b/other/tasks/task-1)';
  const team = await mount(<RichTextView audience="team" source={source} />);
  const client = await mount(<RichTextView audience="client" source={source} />);
  try {
    expect(team.all('a')).toHaveLength(3);
    expect(team.all('a')[0]?.getAttribute('rel')).toBe('noopener noreferrer nofollow');
    expect(team.all('a')[0]?.getAttribute('target')).toBe('_blank');
    expect(team.all('a')[2]?.hasAttribute('target')).toBe(false);
    expect(client.all('a')).toHaveLength(2);
    expect(client.host.textContent).toContain('Private');
    expect(client.host.innerHTML).not.toContain('/b/other');
  } finally {
    await team.unmount();
    await client.unmount();
  }
});

it.each([
  '<script>alert(1)</script>',
  '<img src=x onerror=alert(1)>',
  '[x](javascript:alert(1))',
  '[x](data:text/html,evil)',
  '[x](//evil.example)',
  '<iframe src="https://example.com"></iframe>',
])('renders hostile source as inert words: %s', async (source) => {
  const mounted = await mount(<RichTextView audience="team" source={source} />);
  try {
    expect(mounted.all('script,img,iframe,style')).toHaveLength(0);
    for (const element of mounted.all('*')) {
      expect([...element.attributes].filter((attr) => /^on/iu.test(attr.name))).toHaveLength(0);
    }
    expect(mounted.all('a')).toHaveLength(0);
    expect(mounted.host.textContent).not.toBe('');
  } finally {
    await mounted.unmount();
  }
});
