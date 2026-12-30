// SPDX-License-Identifier: AGPL-3.0-only
//
// The onboarding page as its own cases open it: over a server stand-in and a hosted tab's live
// channel, for the made-up client. Every name is made up. A harness, not a suite.

import type { ReactElement } from 'react';
import type {
  OnboardingReadResult,
  OnboardingStepView,
} from '../../packages/core-wire/src/index.ts';
import { OnboardingScreen } from '../../apps/web/src/screens/Onboarding.tsx';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { hostedStandIn, realtimeOn } from '../support/hosted-stand-in.ts';
import { HARBOUR, NATHAN } from '../visual/made-up-access.ts';
import { ONBOARDING } from '../visual/made-up-onboarding.ts';
import { mount, settle, type Mounted } from './mount.tsx';

const READ = '/onboarding/read';
const START = '/onboarding/start';
const RESULT = '/onboarding/step_result';
const RESTART = '/onboarding/restart';
const opened: { readonly page: Mounted; readonly stop: () => void }[] = [];

interface Sent {
  readonly path: string;
  readonly body: Record<string, unknown>;
}

export interface OnboardingPage {
  readonly page: Mounted;
  readonly sent: readonly Sent[];
  readonly reads: () => readonly Sent[];
  readonly starts: () => readonly Sent[];
  readonly results: () => readonly Sent[];
  readonly restarts: () => readonly Sent[];
  /** Something changed on the board, and the page has heard of it. */
  readonly changed: () => Promise<void>;
  readonly screen: (id?: string, grantKey?: string) => ReactElement;
}

export const outage = (): Response => new Response('{}', { status: 503 });

export const stored = (recordId: string): Response =>
  Response.json({ applied: true, recordId, detail: {} });

export const refusedAs = (code: string, status: number): Response =>
  Response.json({ refused: true, code, names: [], fixes: [] }, { status });

/** The page on a hosted live channel; `answer` is what each read gets, `begin` each write. */
export async function open(
  answer: () => unknown = () => ONBOARDING,
  begin: () => Response | Promise<Response> = outage,
): Promise<OnboardingPage> {
  const realtime = realtimeOn();
  const sent: Sent[] = [];
  const hosted = hostedStandIn((url, init) => {
    const path = new URL(String(url)).pathname;
    sent.push({ path, body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown> });
    if (path.endsWith('/team/list')) {
      const people = [{ personId: NATHAN.personId, name: NATHAN.name }];
      return Promise.resolve(Response.json({ ok: true, you: NATHAN.personId, people }));
    }
    if ([START, RESULT, RESTART].some((write) => path.endsWith(write)))
      return Promise.resolve(begin());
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
  const to = (command: string) => () => sent.filter((each) => each.path.endsWith(command));
  const changed = async () => {
    await hosted.changed('board');
    await settle();
  };
  return {
    page,
    sent,
    reads: to(READ),
    starts: to(START),
    results: to(RESULT),
    restarts: to(RESTART),
    changed,
    screen,
  };
}

/** Close every page a case opened; each file calls it after each case. */
export async function closePages(): Promise<void> {
  for (const { page, stop } of opened.splice(0)) {
    // eslint-disable-next-line no-await-in-loop -- one page at a time
    if (page.host.isConnected) await page.unmount();
    stop();
  }
}

export const text = (page: Mounted, selector: string): string =>
  page.all(selector)[0]?.textContent ?? '';

/** A write's answer and the read behind it have both landed. */
export async function landed(): Promise<void> {
  // eslint-disable-next-line no-await-in-loop -- one turn after the other
  for (let turn = 0; turn < 6; turn += 1) await settle();
}

/** The made-up onboarding with its call held: the next step opens. */
export const callHeld = (): OnboardingReadResult => ({
  ...ONBOARDING,
  onboarding: {
    ...ONBOARDING.onboarding,
    steps: ONBOARDING.onboarding.steps.map((step) =>
      step.key === 'kickoff-call'
        ? { ...step, state: 'done', ownerPersonId: null, result: 'Call held' }
        : step,
    ),
  },
});

/** A copy of the made-up steps with the call changed: every case reads the one list. */
export const withCall = (change: Partial<OnboardingStepView>): OnboardingStepView[] => {
  const changed = (step: OnboardingStepView): OnboardingStepView =>
    step.key === 'kickoff-call' ? { ...step, ...change } : step;
  return ONBOARDING.onboarding.steps.map((step) => changed(step));
};
