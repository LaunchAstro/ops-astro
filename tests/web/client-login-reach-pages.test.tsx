// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
/* oxlint-disable no-await-in-loop -- a client sends each answer and follows each link in order */
/* oxlint-disable max-lines-per-function -- the complete website save/submit journey stays together */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { serverUrl } from '../acceptance/world.ts';
import { scanReference } from '../acceptance/reference-bodies.ts';
import { useSignInWorld, world } from '../api/sign-in-world.ts';
import { until } from './sign-in-page-world.tsx';
import { clientOf, type Opened } from './client-login-lands-world.tsx';
import { loginReach, pendingReference, valueOf } from './client-login-reach-world.tsx';
import { WEBSITE_V1, websiteReadiness } from '../../packages/core-records/src/voice/index.ts';
import { sampleAnswers } from '../records/website-onboarding-samples/answers.ts';
import { referencesApi } from '../../apps/web/src/screens/brand-voice/references/api.ts';
import { MEDIA_STORE } from '../acceptance/media-envelope.ts';

useSignInWorld('clientreachpages');
let page: Opened | undefined;
afterEach(async () => {
  await page?.view.unmount();
  page = undefined;
  sessionStorage.clear();
});

it.skipIf(serverUrl === undefined).each(['alpha', 'bravo'] as const)(
  '%s client follows References and roadmap from welcome, and all five menu links',
  async (key) => {
    const login = await loginReach(key);
    page = login.page;
    const { view } = page;
    const base = `/portal/${login.at.clientId}`;
    for (const [suffix, screen] of [
      ['/brand-voice/references/', 'brand-voice-references'],
      ['/brand-voice/roadmap/', 'roadmap-results'],
    ]) {
      await page.go(`${base}/brand-voice/`);
      await until(() => view.find(`.content a[href="${base}${suffix}"]`) !== null, 'welcome door');
      const href = view.find(`.content a[href="${base}${suffix}"]`)?.getAttribute('href');
      if (href === null || href === undefined) throw new Error('The welcome door has no address.');
      // These are document links. Follow the emitted address as the browser does on navigation.
      await page.go(href);
      await until(() => view.find(`[data-screen="${screen}"]`) !== null, 'destination');
      expect(view.find('[data-outcome="denied"]')).toBeNull();
    }
    for (const [suffix, screen] of [
      ['/brand-voice/', 'brand-voice'],
      ['/brand-voice/references/', 'brand-voice-references'],
      ['/website/', 'website-onboarding'],
      ['/brand-voice/roadmap/', 'roadmap-results'],
      ['/voice/', 'voice-pack'],
    ]) {
      await view.click(`nav[aria-label="Your pages"] a[href="${base}${suffix}"]`);
      await until(() => view.find(`[data-screen="${screen}"]`) !== null, 'menu destination');
      expect(view.all('nav[aria-label="Your pages"] [aria-current="page"]')).toHaveLength(1);
    }
  },
  60_000,
);

it.skipIf(serverUrl === undefined)(
  'the enrolled client uploads, annotates, reads and removes its own reference',
  async () => {
    const login = await loginReach('alpha');
    page = login.page;
    const upload = await pendingReference(login);
    valueOf(
      await login.refs.annotate(upload.referenceId, 'likes', 'Clear short sentences', randomUUID()),
    );
    valueOf(await login.refs.complete(upload.referenceId, randomUUID()));
    // Until it is checked the client's own page says so, and neither it nor the API gives the file.
    const { view } = page;
    await page.go(`/portal/${login.at.clientId}/brand-voice/references/`);
    await until(() => view.find('[data-reference-check]') !== null, 'file being checked');
    expect(view.find('[data-reference]')?.textContent).toContain('Being checked for viruses.');
    expect(view.find('[data-reference-download]')).toBeNull();
    expect(view.find('[data-reference]')?.textContent).not.toContain('Download');
    expect(await login.refs.signRead(upload.referenceId)).toMatchObject({
      refused: true,
      code: 'REFERENCE_NOT_READY',
    });
    await scanReference(world.db.admin, upload.referenceId);
    const list = valueOf(await login.refs.list());
    expect(list.references).toEqual([
      expect.objectContaining({
        referenceId: upload.referenceId,
        status: 'ready',
        likes: 'Clear short sentences',
      }),
    ]);
    const read = valueOf(await login.refs.signRead(upload.referenceId));
    expect(read.method).toBe('GET');
    expect(Date.parse(read.expiresAt)).toBeGreaterThan(Date.now());
    valueOf(await login.refs.remove(upload.referenceId, randomUUID()));
    expect(valueOf(await login.refs.list()).references).toEqual([]);
    expect(await login.refs.signRead(upload.referenceId)).toMatchObject({ refused: true });
  },
);

it.skipIf(serverUrl === undefined)(
  'the client saves and submits its website form without reaching another client',
  async () => {
    const login = await loginReach('alpha');
    page = login.page;
    const answers = sampleAnswers(
      JSON.parse(
        readFileSync(
          join(
            import.meta.dirname,
            '../../packages/core-records/src/voice/website-onboarding-v1.json',
          ),
          'utf8',
        ),
      ),
      JSON.parse(
        readFileSync(
          join(import.meta.dirname, '../records/website-onboarding-samples/health.json'),
          'utf8',
        ),
      ),
    );
    answers['q_f7eb83a31d33'] = {
      main: 'https://drive.google.com/drive/folders/madeup',
      followup: '',
      note: '',
    };
    expect(websiteReadiness(WEBSITE_V1, answers).ready).toBe(true);
    const form = { clientId: login.at.clientId, form: 'website_onboarding' };
    for (const [questionCode, value] of Object.entries(answers)) {
      valueOf(
        await login.operations.mutate('questionnaire.answer', {
          ...form,
          version: WEBSITE_V1.version,
          questionCode,
          value,
        }),
      );
    }
    valueOf(await login.operations.mutate('questionnaire.submit', form));
    const read = valueOf(
      await login.operations.read('questionnaire.get', { ...form, snapshots: true }),
    );
    expect(read).toMatchObject({
      questionnaire: {
        clientId: login.at.clientId,
        form: 'website_onboarding',
        answers,
        submissions: [expect.objectContaining({ version: WEBSITE_V1.version, answers })],
      },
    });
    for (const key of ['alpha', 'bravo'] as const) {
      const clientId = await clientOf(key, 'Other Client');
      expect(await login.operations.read('questionnaire.get', { ...form, clientId })).toMatchObject(
        { refused: true },
      );
      expect(
        await login.operations.mutate('questionnaire.answer', {
          ...form,
          clientId,
          version: WEBSITE_V1.version,
          questionCode: 'q_f7eb83a31d33',
          value: answers['q_f7eb83a31d33'],
        }),
      ).toMatchObject({ refused: true });
      expect(
        await login.operations.mutate('questionnaire.submit', { ...form, clientId }),
      ).toMatchObject({ refused: true });
    }
  },
  60_000,
);

it.skipIf(serverUrl === undefined).each(['alpha', 'bravo'] as const)(
  'a client login cannot read or change a reference owned by another client in %s',
  async (key) => {
    const owner = await loginReach(key);
    page = owner.page;
    const upload = await pendingReference(owner);
    valueOf(await owner.refs.complete(upload.referenceId, randomUUID()));
    await scanReference(world.db.admin, upload.referenceId);
    await page.view.unmount();
    page = undefined;
    sessionStorage.clear();
    const other = await loginReach('alpha');
    page = other.page;
    const wrongClient = referencesApi(other.operations, owner.at.clientId);
    const calls = MEDIA_STORE.calls.length;
    const denied = await Promise.all([
      wrongClient.list(),
      wrongClient.start(upload.file, randomUUID()),
      other.refs.signRead(upload.referenceId),
      other.refs.parts(upload.referenceId),
      other.refs.complete(upload.referenceId, randomUUID()),
      other.refs.annotate(upload.referenceId, 'likes', 'Must not be saved', randomUUID()),
      other.refs.remove(upload.referenceId, randomUUID()),
    ]);
    for (const answer of denied) {
      expect(answer).toMatchObject({ refused: true });
      expect(JSON.stringify(answer)).not.toContain(upload.file.originalName);
    }
    expect(MEDIA_STORE.calls).toHaveLength(calls);
    expect(valueOf(await other.refs.list()).references).toEqual([]);
    expect(valueOf(await owner.refs.list()).references).toEqual([
      expect.objectContaining({ referenceId: upload.referenceId, status: 'ready', likes: '' }),
    ]);
  },
  60_000,
);
