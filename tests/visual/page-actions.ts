// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import type { BuiltPage } from './app-pages.ts';

const referenceNote = 'Direct language and a welcoming tone.';
const isLegal = (id: string) => id === 'agency:legal' || id === 'agency:installation-legal';

async function waitForPublication({ id, page }: BuiltPage, title: string): Promise<void> {
  const owner = id === 'agency:legal' ? 'Alpha' : 'this installation';
  const legal = page.locator('[data-screen="legal"]');
  await legal.getByText(`Sample ${title} for ${owner}.`, { exact: true }).waitFor();
  await legal.getByText('Version 1.0, published 2026-09-20').waitFor();
}

export async function waitForPageContent(built: BuiltPage): Promise<void> {
  const { id, page } = built;
  if (id === 'agency:settings') {
    const list = page.locator('[data-sessions="list"]');
    await list.getByText('This session', { exact: true }).waitFor();
    await list.getByText('Another session', { exact: true }).waitFor();
  }
  if (id === 'portal:brand-voice-references') {
    const files = page.locator('[data-reference-list]');
    await files.getByText('Writing examples.pdf').waitFor();
    await files.getByText(referenceNote).waitFor();
  }
  if (isLegal(id)) await waitForPublication(built, 'privacy policy');
}

export async function checkPageActions(built: BuiltPage): Promise<void> {
  const { id, page } = built;
  if (id === 'agency:settings') {
    await page.getByRole('button', { name: 'Sign out other sessions', exact: true }).click();
    const confirm = page.locator('[data-confirm="end-others"]');
    await confirm
      .getByRole('button', { name: 'Sign out other sessions now' })
      .click({ trial: true });
    await confirm.getByRole('button', { name: 'Keep them' }).click();
    await confirm.waitFor({ state: 'detached' });
    assert.equal(await page.locator('[data-sessions="list"] tbody tr').count(), 2);
    const requests = await page.requests();
    assert.ok(!requests.some((request) => request.url().endsWith('/sessions/end-others')));
  }
  if (id === 'portal:brand-voice-references') {
    const files = page.locator('[data-reference-list]');
    const download = '**/api/b/*/reference/sign_read';
    await page.route(download, (route) => route.fulfill({ status: 503 }));
    await Promise.all([
      page.waitForResponse(download),
      files.getByRole('button', { name: 'Download' }).click(),
    ]);
    await files.getByText('The file could not be updated.').waitFor();
    await files.getByText(referenceNote).waitFor();
  }
  if (isLegal(id)) {
    const legal = page.locator('[data-screen="legal"]');
    await legal.getByRole('link', { name: 'Client terms' }).click();
    await waitForPublication(built, 'client terms');
    await legal.getByRole('link', { name: 'Data handling' }).click();
    await waitForPublication(built, 'data handling');
  }
}
