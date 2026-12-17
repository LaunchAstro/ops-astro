// SPDX-License-Identifier: AGPL-3.0-only
import type { Page } from 'playwright';
import type { InternalTaskDetail, InternalTaskRead } from '../../packages/core-wire/src/index.ts';
import type { Surface } from './control-sweep.ts';
import { HARBOUR, MERIDIAN, MIA } from './made-up-access.ts';
import { DETAIL, STATE } from './made-up-rows.ts';

const SHARED_FIELDS = ['estimate', 'category', 'stage', 'status'];
// The panel has no Category or Stage select now; the draft keeps both.
export const PANEL_FIELDS: readonly string[] = ['assignee', 'estimate', 'status'];
const DRAFT_FIELDS = ['owner', 'client', ...SHARED_FIELDS];
export const PRIORITY_MARKS: readonly string[] = ['Impact', 'Confidence', 'Ease'];
const EDITOR_MENUS = [...PRIORITY_MARKS, 'Status', 'Assignee', 'Assign to AI'];
const EDITOR = '[data-task-controls][open]';
export const PANEL_PRIORITY = '[data-task-panel] .dtp__scores';

export type TaskVariant = 'normal' | 'empty' | 'assignable';
const VARIANTS: Record<TaskVariant, Partial<InternalTaskDetail>> = {
  normal: {},
  empty: { hasContent: false },
  assignable: {
    myAgents: [
      { agentId: '00000000-0000-4000-8000-000000000081', name: 'Copy executor' },
      { agentId: '00000000-0000-4000-8000-000000000082', name: 'Page reviewer' },
    ],
  },
};

export function taskRead(variant: TaskVariant): InternalTaskRead {
  return {
    ok: true,
    task: {
      ...DETAIL,
      scores: { impact: 7, confidence: 9, ease: 8 },
      rank: { number: 1, score: 504, calc: 'impact 7 × confidence 9 × ease 8 = 504 · derived' },
      ...VARIANTS[variant],
    },
    states: Object.values(STATE),
  };
}

interface SurfaceProps {
  readonly page: Page;
  readonly openBoard: () => Promise<void>;
  readonly openDrawer: (variant?: TaskVariant) => Promise<void>;
}
async function dock(props: SurfaceProps, id: string) {
  await props.openBoard();
  await props.page.locator(`.dock__tab[data-panel=${id}]`).click();
  if (id === 'clients') {
    const list = props.page.locator('[data-panel-id="clients"] .clbook__list');
    const record = (name: string) =>
      list.getByRole('button', { name: `Open ${name}'s record`, exact: true });
    await Promise.all([record(HARBOUR.name).waitFor(), record(MERIDIAN.name).waitFor()]);
  }
}
export function dockSurfaces(props: SurfaceProps): Surface[] {
  return ['notifs', 'ai', 'clients', 'todos'].map((id): Surface => [id, () => dock(props, id)]);
}
async function taskPage(props: SurfaceProps, mode: 'team' | 'agent' | 'editor') {
  await props.openDrawer(mode === 'editor' ? 'assignable' : 'normal');
  await props.page.locator('[data-act=door]').last().click();
  await props.page.locator('#perspective-tab-team').waitFor();
  if (mode === 'agent') await props.page.locator('#perspective-tab-agent').click();
  if (mode === 'editor') await props.page.getByLabel('Edit task details', { exact: true }).click();
}
async function draft(props: SurfaceProps) {
  await props.openBoard();
  await props.page.locator('[data-projects-new-task]').first().click();
}
async function todoSearch(props: SurfaceProps) {
  await dock(props, 'todos');
  await props.page.getByLabel('Choose task scope', { exact: true }).click();
}
/** Fresh preparations for the page, drawer, dock and every option menu. */
export function taskControlSurfaces(props: SurfaceProps, focus?: readonly string[]): Surface[] {
  const surfaces: Surface[] = [
    ['board', props.openBoard, '.content'],
    ['team', () => props.openDrawer()],
    ['page-team', () => taskPage(props, 'team'), '.content'],
    ['page-team-controls', () => taskPage(props, 'editor'), EDITOR],
    [
      'agent',
      async () => {
        await props.openDrawer();
        await props.page
          .getByRole('tab', { name: /^Agent/u })
          .last()
          .click();
      },
    ],
    ['page-agent', () => taskPage(props, 'agent'), '.content'],
    ['draft', () => draft(props)],
    ...dockSurfaces(props),
    ['todos-search', () => todoSearch(props)],
    ...fieldMenus(props),
    ...teamMenus(props),
  ];
  if (focus === undefined) return surfaces;
  for (const name of focus) {
    if (!surfaces.some(([id]) => id === name)) throw new Error(`Unknown task surface: ${name}`);
  }
  return surfaces.filter(([name]) => focus.includes(name));
}

function fieldMenus(props: SurfaceProps): Surface[] {
  const option = (menu: string, name: string) =>
    props.page.locator(menu).getByRole('option', { name, exact: true });
  function select(name: string, field: string, open: () => Promise<void>): Surface {
    const button = `#${field}-control`;
    const menu = `${button}-menu`;
    return [
      name,
      async () => {
        await open();
        await props.page.locator(button).click();
        if (field.endsWith('-client')) await option(menu, HARBOUR.name).waitFor();
        if (field === 'panel-draft-owner') await option(menu, MIA.name).waitFor();
      },
      menu,
    ];
  }
  return [
    ...PANEL_FIELDS.map((name) =>
      select(`team-menu-${name}`, `panel-field-${name}`, props.openDrawer),
    ),
    select('team-menu-client', 'panel-field-client', () => props.openDrawer('empty')),
    select('team-menu-ai', 'panel-assign-ai', () => props.openDrawer('assignable')),
    ...DRAFT_FIELDS.map((name) =>
      select(`draft-menu-${name}`, `panel-draft-${name}`, () => draft(props)),
    ),
    ...['person', 'client'].map((name) =>
      select(`todos-menu-${name}`, `todos-${name}`, () => todoSearch(props)),
    ),
    select('todos-menu-family', 'todos-family', async () => {
      await todoSearch(props);
      await props.page.locator('#todos-client-control').click();
      await option('#todos-client-control-menu', HARBOUR.name).click();
    }),
  ];
}

function teamMenus(props: SurfaceProps): Surface[] {
  return [
    ...EDITOR_MENUS.map((name): Surface => [
      `page-team-menu-${name.toLowerCase().replaceAll(' ', '-')}`,
      async () => {
        await taskPage(props, 'editor');
        await props.page.locator(EDITOR).getByRole('button', { name, exact: true }).click();
      },
      EDITOR,
    ]),
    ...PRIORITY_MARKS.map((name): Surface => [
      `team-menu-${name.toLowerCase()}`,
      async () => {
        await props.openDrawer();
        const marks = props.page.locator(PANEL_PRIORITY);
        await marks.locator('summary').click();
        await marks.getByRole('button', { name, exact: true }).click();
      },
      `${PANEL_PRIORITY}[open]`,
    ]),
    [
      'team-menu-tags',
      async () => {
        await props.openDrawer();
        await props.page.locator('#panel-tag-input').focus();
      },
      '#panel-tag-menu',
    ],
    [
      'team-menu-mention',
      async () => {
        await props.openDrawer();
        await props.page.locator('#panel-comment-body').fill('@');
      },
      '#panel-comment-mentions',
    ],
  ];
}
