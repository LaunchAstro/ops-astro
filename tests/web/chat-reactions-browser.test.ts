// SPDX-License-Identifier: AGPL-3.0-only
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import type { BrowserContext, Page } from 'playwright';
import { eachBuiltPage, withSignedInApp } from '../visual/app-pages.ts';
import { answerMadeUp } from '../visual/made-up-api.ts';
import { NATHAN } from '../visual/made-up-access.ts';

const CHANNEL = '11111111-1111-4111-8111-111111111111';
const MESSAGE = '22222222-2222-4222-8222-222222222222';
type Write = Record<string, unknown>;
async function reactionApi(context: BrowserContext, writes: Write[]): Promise<void> {
  let mine = false;
  await context.route(/\/chat\//u, async (route) => {
    const name = new URL(route.request().url()).pathname.split('/').at(-1);
    const body = route.request().postDataJSON() as Write;
    let answer: unknown;
    if (name === 'conversations')
      answer = {
        ok: true,
        conversations: [
          {
            conversationId: CHANNEL,
            kind: 'channel',
            name: 'launch-team',
            members: [NATHAN.personId],
            joinedAt: '2026-12-10T00:00:00Z',
            lastRead: '2026-12-11T01:00:00Z',
            lastMessageAt: '2026-12-11T01:00:00Z',
            unread: 0,
            canManage: false,
          },
        ],
      };
    else if (name === 'channels') answer = { ok: true, channels: [] };
    else if (name === 'messages')
      answer = {
        ok: true,
        conversationId: CHANNEL,
        lastRead: '2026-12-11T01:00:00Z',
        messages: [
          {
            id: MESSAGE,
            authorId: NATHAN.personId,
            author: 'Nathan',
            at: '2026-12-11T01:00:00Z',
            body: 'Ready for the team launch',
            reactions: mine ? [{ emoji: '🚀', count: 1, mine }] : [],
          },
        ],
      };
    else {
      if (name === 'react') {
        writes.push(body);
        mine = body['present'] === true;
      }
      answer = { ok: true, recordId: CHANNEL, revision: null };
    }
    await route.fulfill({ json: answer });
  });
}
async function capture(page: Page, name: string): Promise<void> {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    ),
  ).toBeLessThanOrEqual(1);
  const out = process.env['CHAT_CAPTURE_DIR'];
  if (out === undefined) return;
  mkdirSync(out, { recursive: true });
  await page.screenshot({ path: join(out, `${name}.png`), fullPage: true });
}
async function exercise(page: Page, name: string, writes: Write[]): Promise<void> {
  await page.goto(new URL(`/chat?conversation=${CHANNEL}`, page.url()).href);
  await page.getByText('Ready for the team launch', { exact: true }).waitFor();
  const action = page.getByRole('button', { name: 'Add reaction', exact: true });
  await action.focus();
  expect(await action.isVisible()).toBe(true);
  expect(await action.evaluate((button) => document.activeElement === button)).toBe(true);
  await expect
    .poll(async () => await action.locator('..').evaluate((bar) => getComputedStyle(bar).opacity))
    .toBe('1');
  expect(await action.evaluate((button) => document.activeElement === button)).toBe(true);
  await page.keyboard.press('Enter');
  const picker = page.getByRole('dialog', { name: 'Add reaction' });
  expect(await picker.locator('[aria-label="Choose a reaction"] button').count()).toBe(6);
  await capture(page, `${name}-reaction-picker`);
  await page.getByRole('button', { name: 'Rocket', exact: true }).focus();
  await page.keyboard.press('Enter');
  await picker.waitFor({ state: 'hidden' });
  const count = page.getByRole('button', { name: 'Rocket: 1', exact: true });
  await count.waitFor();
  expect(await count.getAttribute('aria-pressed')).toBe('true');
  await capture(page, `${name}-reaction-count`);
  await count.click();
  await count.waitFor({ state: 'hidden' });
  expect(writes.map((write) => [write['messageId'], write['emoji'], write['present']])).toEqual([
    [MESSAGE, '🚀', true],
    [MESSAGE, '🚀', false],
  ]);
}
it('staff add and remove counted reactions by keyboard on phone and desktop in both themes', async () => {
  await withSignedInApp(async (app) => {
    const writes: Write[] = [];
    await eachBuiltPage(
      {
        ...app,
        widths: [390, 1480],
        themes: ['light', 'dark'],
        pages: ['agency:chat'],
        route: async ({ signedIn }) => {
          writes.length = 0;
          await answerMadeUp(signedIn.context);
          await reactionApi(signedIn.context, writes);
        },
      },
      async ({ page, name }) => await exercise(page, name, writes),
    );
  });
}, 180_000);
