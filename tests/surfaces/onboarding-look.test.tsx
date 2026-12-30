// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// The onboarding page: one client's onboarding laid out as tasks in phases,
// drawn from `onboarding.read` for the client its address names and kept
// current on the board's topic (#4201). Built from the kit with no private
// style. A server stand-in answers; every name is made up. The commands' and
// the read's own cases are under `tests/onboarding/`.

import { afterEach, describe, expect, it } from 'vitest';
import type { OnboardingReadResult } from '../../packages/core-wire/src/index.ts';
import { OnboardingScreen } from '../../apps/web/src/screens/Onboarding.tsx';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { matchRoute } from '../../apps/web/src/routes.ts';
import { hostedStandIn, realtimeOn } from '../support/hosted-stand-in.ts';
import { HARBOUR, NATHAN } from '../visual/made-up-access.ts';
import { ONBOARDING } from '../visual/made-up-onboarding.ts';
import { mount, settle, type Mounted } from './mount.tsx';

const READ = '/onboarding/read';
const STEPS = ONBOARDING.onboarding.steps;
const opened: { readonly page: Mounted; readonly stop: () => void }[] = [];

const refusal = (): Response =>
  Response.json({ refused: true, code: 'NOT_FOUND', names: [], fixes: [] }, { status: 404 });

/** The page over a hosted tab's live channel; `answer` is what each onboarding read gets. */
async function open(answer: () => unknown = () => ONBOARDING) {
  const realtime = realtimeOn();
  const sent: { readonly path: string; readonly body: Record<string, unknown> }[] = [];
  const hosted = hostedStandIn((url, init) => {
    const path = new URL(String(url)).pathname;
    sent.push({ path, body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown> });
    if (path.endsWith('/team/list')) {
      const people = [{ personId: NATHAN.personId, name: NATHAN.name }];
      return Promise.resolve(Response.json({ ok: true, you: NATHAN.personId, people }));
    }
    const said = answer();
    return Promise.resolve(said instanceof Response ? said : Response.json(said));
  }, realtime.fake);
  const client = new OperationsClient({
    origin: 'http://api.test',
    businessKey: 'alpha',
    signedIn: true,
    fetch: hosted.fetch,
  });
  const screen = (id?: string, grantKey = 'alpha:nathan') => (
    <OnboardingScreen client={client} grantKey={grantKey} clientId={id} />
  );
  const page = await mount(screen(HARBOUR.clientId));
  opened.push({ page, stop: () => realtime.stop() });
  await settle();
  await hosted.joined();
  await settle();
  const reads = () => sent.filter((each) => each.path.endsWith(READ));
  const changed = async () => {
    await hosted.changed('board');
    await settle();
  };
  return { page, sent, reads, changed, screen };
}

afterEach(async () => {
  for (const { page, stop } of opened.splice(0)) {
    // eslint-disable-next-line no-await-in-loop -- one page at a time
    if (page.host.isConnected) await page.unmount();
    stop();
  }
});

const text = (page: Mounted, selector: string): string => page.all(selector)[0]?.textContent ?? '';

/** An element's data attributes, read through the DOM's own map. */
const data = (element: Element | null | undefined): DOMStringMap =>
  element instanceof HTMLElement ? element.dataset : {};

/** What the read answers while nothing is wrong. */
const standing = (): unknown => ONBOARDING;

/** The made-up onboarding with its call held: the next step opens. */
const callHeld = (): OnboardingReadResult => ({
  ...ONBOARDING,
  onboarding: {
    ...ONBOARDING.onboarding,
    steps: STEPS.map((step) =>
      step.key === 'kickoff-call'
        ? { ...step, state: 'done', ownerPersonId: null, result: 'Call held' }
        : step,
    ),
  },
});

describe('the onboarding page: what it draws', () => {
  it('phases and dependencies: each step in its phase, marked agent-run, needs a person or waits on the client, with what it waits for', async () => {
    const { page, reads } = await open();
    expect(reads()[0]?.body).toEqual({ clientId: HARBOUR.clientId });
    expect(text(page, '[data-onboarding-client]')).toContain(HARBOUR.name);
    const phases = page
      .all('[data-onboarding-phase]')
      .map((phase) => data(phase)['onboardingPhase']);
    expect(phases).toEqual(['Kick-off', 'Access']);
    for (const step of STEPS) {
      const row = page.find(`[data-step="${step.key}"]`);
      expect(data(row?.closest('[data-onboarding-phase]'))['onboardingPhase']).toBe(step.phase);
      // The phase is the heading's; the title under it does not say it again.
      expect(`${step.phase}: ${row?.querySelector('strong')?.textContent ?? ''}`).toBe(step.title);
      expect(row?.querySelector('[data-step-kind]')?.textContent).toBe(
        { agent: 'Agent runs it', person: 'Needs a person', client: 'Waits on the client' }[
          step.kind
        ],
      );
    }
    expect(text(page, '[data-step="access-grant"] [data-step-after]')).toBe(
      'After Hold the kick-off call',
    );
  });

  it('a finished step shows its result, and one that waits for a person says whose move it is', async () => {
    const { page } = await open();
    expect(text(page, '[data-step="welcome-email"] [data-step-result]')).toBe(STEPS[0]?.result);
    expect(text(page, '[data-step="kickoff-call"] [data-step-state]')).toBe(
      `Ready: ${NATHAN.name}’s move`,
    );
  });

  it('an onboarding that stopped after two failures says so', async () => {
    const { page } = await open(() => ({
      ...ONBOARDING,
      onboarding: {
        ...ONBOARDING.onboarding,
        state: 'stopped',
        steps: STEPS.map((step) =>
          step.key === 'kickoff-call' ? { ...step, state: 'stopped', ownerPersonId: null } : step,
        ),
      },
    }));
    expect(text(page, '[data-onboarding-state]')).toContain('Stopped');
    expect(text(page, '[data-step="kickoff-call"] [data-step-state]')).toBe(
      'Stopped after two failures',
    );
  });
});

describe('the onboarding page: what it reads', () => {
  it('a result recorded elsewhere shows by one more read', async () => {
    let now: OnboardingReadResult = ONBOARDING;
    const { page, reads, changed } = await open(() => now);
    const before = reads().length;
    now = callHeld();
    await changed();
    expect(reads()).toHaveLength(before + 1);
    expect(text(page, '[data-step="kickoff-call"] [data-step-result]')).toBe('Call held');
  });

  it('with no client in its address it reads nothing; a client without an onboarding is said to have none', async () => {
    const none = await open(() => ({ ...ONBOARDING, onboarding: null }));
    expect(none.page.text()).toContain(`${HARBOUR.name} has no onboarding yet.`);
    await none.page.render(none.screen());
    const before = none.sent.length;
    await none.changed();
    expect(none.page.text()).toContain('No client chosen.');
    expect(none.sent).toHaveLength(before);
    expect(matchRoute('/onboarding/')?.id).toBe('agency:onboarding');
  });
});

describe('the onboarding page: a refusal, and another client or person', () => {
  it('a refused read shows no step and is not asked again; an outage offers Try again', async () => {
    let answer = refusal;
    const { page, reads, changed } = await open(() => answer());
    expect(page.find('[data-step]')).toBeNull();
    expect(page.find('[data-outcome="denied"]')).not.toBeNull();
    const before = reads().length;
    await changed();
    expect(reads()).toHaveLength(before);
    answer = () => new Response('{}', { status: 503 });
    const out = await open(() => answer());
    answer = () => Response.json(ONBOARDING);
    await out.page.click('[data-outcome="unavailable"] button');
    await settle();
    expect(out.page.all('[data-step]')).toHaveLength(STEPS.length);
  });

  it('another client or another person never sees the last one’s steps', async () => {
    let answer = standing;
    const { page, screen } = await open(() => answer());
    expect(page.all('[data-step]')).toHaveLength(STEPS.length);
    answer = () => new Response('{}', { status: 503 });
    await page.render(screen('c-another'));
    expect(page.find('[data-step]')).toBeNull();
    answer = standing;
    await page.render(screen(HARBOUR.clientId));
    await settle();
    answer = () => new Response('{}', { status: 503 });
    await page.render(screen(HARBOUR.clientId, 'alpha:mia'));
    expect(page.find('[data-step]')).toBeNull();
    expect(page.text()).not.toContain(HARBOUR.name);
  });
});
