// SPDX-License-Identifier: AGPL-3.0-only
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import type { BrowserContext, Page } from 'playwright';
import { eachBuiltPage, withSignedInApp } from '../visual/app-pages.ts';
import { answerMadeUp } from '../visual/made-up-api.ts';
import { NATHAN } from '../visual/made-up-access.ts';

const CHANNEL = '11111111-1111-4111-8111-111111111111';
const ABOUT = 'Planning the next team launch, with notes for everyone joining this week.';
type Write = { readonly name: string; readonly body: Record<string, unknown> };

async function channelApi(context: BrowserContext, writes: Write[]): Promise<void> {
  let joined = false;
  let about = ABOUT;
  await answerMadeUp(context);
  await context.route(/\/chat\//u, async (route) => {
    const name = new URL(route.request().url()).pathname.split('/').at(-1) ?? '';
    const body = route.request().postDataJSON() as Record<string, unknown>;
    const channel = { conversationId: CHANNEL, name: 'launch-team', about, memberCount: 1, joined };
    let answer: unknown;
    if (name === 'channels') answer = { ok: true, channels: [channel] };
    else if (name === 'conversations')
      answer = {
        ok: true,
        conversations: joined
          ? [
              {
                ...channel,
                kind: 'channel',
                members: [NATHAN.personId],
                creatorId: NATHAN.personId,
                createdAt: '2026-12-09T01:00:00Z',
                joinedAt: '2026-12-11T01:00:00Z',
                canManage: true,
                lastRead: null,
                lastMessageAt: null,
                unread: 0,
              },
            ]
          : [],
      };
    else if (name === 'messages')
      answer = { ok: true, conversationId: CHANNEL, lastRead: null, messages: [] };
    else {
      writes.push({ name, body });
      if (name === 'join') joined = true;
      if (name === 'rename_group') about = String(body['about']);
      answer = { recordId: CHANNEL, revision: null, detail: { conversationId: CHANNEL } };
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
  await page.goto(new URL('/chat?browse=channels', page.url()).href);
  const search = page.getByRole('searchbox', { name: 'Find a channel' });
  await search.fill('launch');
  await page.getByRole('button', { name: 'Join', exact: true }).waitFor();
  await capture(page, `${name}-browse`);
  await search.press('Tab');
  expect(await page.evaluate(() => document.activeElement?.textContent)).toBe('Join');
  await page.keyboard.press('Enter');
  await page.waitForURL(`**/chat?conversation=${CHANNEL}`);
  await page.getByText(ABOUT, { exact: true }).waitFor();
  expect(await page.locator('.chead__name').textContent()).not.toContain(ABOUT);
  await page.getByRole('button', { name: 'Edit description' }).click();
  await page.getByRole('textbox', { name: 'Description' }).fill('Updated plan');
  await capture(page, `${name}-description`);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByRole('dialog', { name: 'Edit description' }).waitFor({ state: 'hidden' });
  await expect.poll(() => page.locator('.intro__about').textContent()).toBe('Updated plan');
  await capture(page, `${name}-conversation`);
  const saved = writes.find((one) => one.name === 'rename_group');
  expect(saved?.body).toMatchObject({ conversationId: CHANNEL, about: 'Updated plan' });
  expect(saved?.body).not.toHaveProperty('name');
  const composer = page.locator('.chat-composer textarea');
  await composer.fill('Ready to launch');
  await composer.press('Enter');
  await expect
    .poll(() => writes.find((one) => one.name === 'send_group')?.body['body'])
    .toBe('Ready to launch');
}

it('staff browse, join, edit and send in channels by keyboard on phone and desktop in both themes', async () => {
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
          await channelApi(signedIn.context, writes);
        },
      },
      async ({ page, name }) => await exercise(page, name, writes),
    );
  });
}, 180_000);
