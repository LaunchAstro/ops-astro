// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
import { act } from 'react';
import { expect, it } from 'vitest';
import { press } from './perspective-support.tsx';
import { realm } from './task-timer-recovery-support.tsx';
import { draftTab } from './projects-draft-app-support.tsx';
import { chooseMark, KEY, marksWorld } from './p08-rank-marks-support.tsx';
import { houseOptions } from './p08-rank-marks-select-support.tsx';

it('page and panel use independently labelled house menus with exactly nullable whole1–10 choices and Escape', async () => {
  const server = marksWorld();
  const app = await realm(server.fetch, draftTab(), '/task/' + KEY);
  await app.view.click('main [data-panel-door="open"]');
  const page = app.view.host.querySelector<HTMLButtonElement>('#page-score-confidence button');
  const panel = app.view.host.querySelector<HTMLButtonElement>('#panel-score-confidence button');
  expect(page?.id).not.toBe(panel?.id);
  expect(page?.getAttribute('aria-haspopup')).toBe('listbox');
  expect(panel?.getAttribute('aria-haspopup')).toBe('listbox');
  expect(await houseOptions(page)).toEqual([
    { value: '', text: 'Not set', disabled: false, selected: false },
    ...Array.from({ length: 10 }, (_, index) => ({
      value: String(index + 1),
      text: String(index + 1),
      disabled: false,
      selected: index + 1 === 9,
    })),
  ]);
  expect(page?.getAttribute('aria-expanded')).toBe('false');
  expect(server.writes()).toEqual([]);
  expect(server.unexpected).toEqual([]);
});

it('keeps priority marks beside Rank and dismisses them before the task panel', async () => {
  const server = marksWorld();
  const { view } = await realm(server.fetch, draftTab(), '/task/' + KEY);
  await view.click('main [data-panel-door="open"]');
  const slider = '.mstrip [aria-label="Priority marks"]';
  const trigger = view.host.querySelector(slider);
  const scores = trigger?.closest('details');
  expect(scores?.previousElementSibling).toBe(view.find('[data-task-panel] [data-fact="rank"]'));
  await view.click(slider);
  expect(scores?.open).toBe(true);
  expect(scores?.textContent).not.toContain('impact 7 × confidence 9');
  expect(view.find('[data-calc]')?.textContent).toContain('impact 7 × confidence 9');
  await view.click(slider);
  expect(scores?.open).toBe(false);
  await view.click(slider);
  await view.click('#panel-score-confidence button');
  await press(view, '#panel-score-confidence button', 'Escape');
  expect(scores?.open).toBe(true);
  await press(view, '#panel-score-confidence button', 'Escape');
  expect(scores?.open).toBe(false);
  expect(document.activeElement).toBe(trigger);
  expect(view.find('[data-task-panel]')).not.toBeNull();
  expect(server.writes()).toEqual([]);
});

it('dismisses priority marks on a tap in the panel or a click elsewhere without stealing focus', async () => {
  const server = marksWorld();
  const { view } = await realm(server.fetch, draftTab(), '/task/' + KEY);
  await view.click('main [data-panel-door="open"]');
  const slider = '.mstrip [aria-label="Priority marks"]';
  const scores = view.host.querySelector(slider)?.closest('details');
  await view.click(slider);
  await view.click('#panel-score-impact button');
  expect(scores?.open).toBe(true);
  expect(scores?.querySelector('[role="listbox"]')).not.toBeNull();
  await act(() => {
    view
      .find('[data-task-panel] .mstrip')
      ?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch' }));
  });
  expect(scores?.open).toBe(false);
  await view.click(slider);
  expect(scores?.querySelector('[role="listbox"]')).toBeNull();
  await view.click('#panel-score-ease button');
  const page = view.host.querySelector<HTMLButtonElement>('#page-score-confidence button');
  page?.focus();
  await view.click('#page-score-confidence button');
  expect(scores?.open).toBe(false);
  expect(page?.getAttribute('aria-expanded')).toBe('true');
  expect(document.activeElement).toBe(page);
  await view.click(slider);
  expect(scores?.querySelector('[role="listbox"]')).toBeNull();
  expect(server.writes()).toEqual([]);
});

it('unsaved task title keeps score controls disabled without discarding the draft', async () => {
  const server = marksWorld();
  const app = await realm(server.fetch, draftTab(), '/task/' + KEY);
  await app.view.type('#task-title', 'Unsaved operator words');
  expect(app.view.find('#page-score-impact button')).toHaveProperty('disabled', true);
  await app.view.click('#page-score-impact button');
  expect(server.writes()).toEqual([]);
  expect(app.view.find('#task-title')).toHaveProperty('value', 'Unsaved operator words');
  expect(server.unexpected).toEqual([]);
});

it.each(['missing', 'delegated'] as const)(
  '%s detail never reconstructs raw marks from a rank calculation',
  async (mode) => {
    const server = marksWorld();
    const fetch: typeof globalThis.fetch = async (url, init) => {
      const answer = await server.fetch(url, init);
      if (!String(url).endsWith('/task/read')) return answer;
      const result = await answer.json();
      Reflect.deleteProperty(result.task, mode === 'missing' ? 'scores' : 'client');
      return Response.json(result);
    };
    const app = await realm(fetch, draftTab(), '/task/' + KEY);
    expect(app.view.text()).toContain('Budget pacing fix');
    expect(app.view.find('#page-score-impact button')).toBeNull();
    await app.view.click('main [data-panel-door="open"]');
    expect(app.view.find('[data-task-panel] [data-fact="rank"]')).not.toBeNull();
    expect(app.view.find('[data-task-panel] [aria-label="Priority marks"]')).toBeNull();
    expect(server.writes()).toEqual([]);
    expect(server.unexpected).toEqual([]);
  },
);

it('fresh authority refusal is a known answer, retains displayed marks and never claims an uncertain prior write', async () => {
  const server = marksWorld();
  server.deny(true);
  const app = await realm(server.fetch, draftTab(), '/task/' + KEY);
  await chooseMark(app.view, 'page', 'impact', '10');
  expect(server.writes()).toHaveLength(1);
  expect(server.effects()).toBe(0);
  expect(app.view.text()).toContain('SCOPE_NOT_GRANTED');
  expect(app.view.text()).not.toContain('may already have been stored');
  expect(app.view.find('[data-score-retry]')).toBeNull();
  expect(app.view.find('#page-score-impact button')).toHaveProperty('textContent', '7');
  expect(app.view.find('#page-score-ease button')).toHaveProperty('disabled', true);
  expect(server.unexpected).toEqual([]);
});
