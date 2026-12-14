// SPDX-License-Identifier: AGPL-3.0-only
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import type { BrowserContext, Page } from 'playwright';
import { eachBuiltPage, withSignedInApp } from '../visual/app-pages.ts';
import { answerMadeUp } from '../visual/made-up-api.ts';
import { NATHAN } from '../visual/made-up-access.ts';

const CHANNEL = '11111111-1111-4111-8111-111111111111';
const ROOT = '22222222-2222-4222-8222-222222222222';
const REPLY = '33333333-3333-4333-8333-333333333333';
type Write = Record<string, unknown>;
function threadMessages() {
  return [
    {
      id: ROOT,
      parentId: null,
      authorId: NATHAN.personId,
      author: 'Nathan',
      at: '2026-12-11T01:00:00Z',
      body: 'Launch root',
    },
    {
      id: REPLY,
      parentId: ROOT,
      authorId: NATHAN.personId,
      author: 'Nathan',
      at: '2026-12-11T01:01:00Z',
      body: 'Existing reply',
    },
  ];
}
async function threadApi(context: BrowserContext, writes: Write[]): Promise<void> {
  const messages = threadMessages();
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
            lastRead: '2026-12-11T01:01:00Z',
            lastMessageAt: messages.at(-1)?.at,
            unread: 0,
            canManage: false,
          },
        ],
      };
    else if (name === 'channels') answer = { ok: true, channels: [] };
    else if (name === 'messages')
      answer = { ok: true, conversationId: CHANNEL, lastRead: messages.at(-1)?.at, messages };
    else {
      if (name === 'send_group') {
        writes.push(body);
        messages.push({
          id: '44444444-4444-4444-8444-444444444444',
          parentId: ROOT,
          authorId: NATHAN.personId,
          author: 'Nathan',
          at: '2026-12-11T01:02:00Z',
          body: String(body['body']),
        });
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
  const rootAction = page.locator(`[data-thread-root="${ROOT}"]`);
  await rootAction.waitFor();
  expect(await rootAction.textContent()).toBe('1 reply');
  expect(await page.locator('.chat-main').getByText('Existing reply').count()).toBe(0);
  await rootAction.focus();
  await page.keyboard.press('Enter');
  const panel = page.getByRole('complementary', { name: 'Thread', exact: true });
  await panel.waitFor();
  await panel.getByText('Existing reply', { exact: true }).waitFor();
  if ((page.viewportSize()?.width ?? 0) < 900)
    expect(await page.locator('.chat-main').isVisible()).toBe(false);
  else expect(await page.locator('.chat-main').isVisible()).toBe(true);
  await panel
    .getByRole('textbox', { name: 'Message thread', exact: true })
    .fill('New threaded reply');
  await panel.getByRole('button', { name: 'Send', exact: true }).click();
  await panel
    .getByRole('region', { name: 'Thread messages', exact: true })
    .getByText('New threaded reply', { exact: true })
    .waitFor();
  await expect.poll(async () => await rootAction.textContent()).toBe('2 replies');
  expect(writes.map((body) => [body['conversationId'], body['parentId'], body['body']])).toEqual([
    [CHANNEL, ROOT, 'New threaded reply'],
  ]);
  await capture(page, `${name}-thread`);
  const link = new URL(`/chat?conversation=${CHANNEL}&thread=${ROOT}#${REPLY}`, page.url());
  await page.goto(link.href);
  await page.locator(`[aria-label="Thread"] [data-message="${REPLY}"].flash-target`).waitFor();
  await capture(page, `${name}-thread-link`);
  await page.getByRole('button', { name: 'Back to conversation' }).focus();
  await page.keyboard.press('Escape');
  await panel.waitFor({ state: 'hidden' });
  expect(await rootAction.evaluate((button) => document.activeElement === button)).toBe(true);
  await page.keyboard.press('Enter');
  await panel.waitFor();
  await page.getByRole('button', { name: 'Back to conversation' }).click();
  await panel.waitFor({ state: 'hidden' });
  expect(await rootAction.evaluate((button) => document.activeElement === button)).toBe(true);
}
it('threads send and paste links with keyboard Back and Escape on phone and desktop in both themes', async () => {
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
          await threadApi(signedIn.context, writes);
        },
      },
      async ({ page, name }) => await exercise(page, name, writes),
    );
  });
}, 180_000);
