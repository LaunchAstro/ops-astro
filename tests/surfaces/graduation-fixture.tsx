// SPDX-License-Identifier: AGPL-3.0-only

import { act, type ReactElement } from 'react';
import { expect } from 'vitest';
import type { RollupFloor } from '../../apps/web/src/data/rollup-floor.ts';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { StepUpContext } from '../../apps/web/src/records/use-money-command.ts';
import { ConnectionsScreen } from '../../apps/web/src/screens/Connections.tsx';
import { GraduationRegion } from '../../apps/web/src/screens/connections/graduation.tsx';
import type {
  ConnectionGraduationResult,
  GraduationRowView,
} from '../../packages/core-wire/src/index.ts';
import { pause } from '../support/react-tick.ts';
import { filingReplies, mandate, screenReplies, type Opening } from './graduation-replies.ts';
import { mount, type Mounted } from './mount.tsx';

export const NOW = Date.parse('2026-09-29T12:00:00Z');

export const tick = async (): Promise<void> => {
  await act(async () => {
    await pause();
    await pause();
    await pause();
    await pause();
  });
};

export function row(
  id: string,
  clientId: string,
  state: GraduationRowView['state'],
  extra: Partial<GraduationRowView> = {},
): GraduationRowView {
  return {
    id,
    clientId,
    actionClass: `social.${id}`,
    classLabel: `Class ${id}`,
    clearance: 'Draft',
    state,
    heldBy: null,
    neverWhy: null,
    promotedAt: null,
    approved: 30,
    edited: 1,
    rejected: 0,
    since: '2026-08-01',
    note: '',
    revision: 3,
    ...extra,
  };
}

function initialRegion(extraHeldRows: readonly GraduationRowView[]): ConnectionGraduationResult {
  return {
    ok: true,
    clients: [
      { id: 'k-a', label: 'Client A', scopes: ['*', 'social.*', 'social.ready', 'social.auto'] },
      { id: 'k-b', label: 'Client B', scopes: ['*', 'social.*', 'social.bready'] },
    ],
    rows: [
      row('ready', 'k-a', 'ready', { note: 'Every post this month went out as drafted.' }),
      row('auto', 'k-a', 'promoted', { promotedAt: '2026-09-20T00:00:00Z', revision: 5 }),
      row('held', 'k-a', 'held', { heldBy: 'm-no' }),
      ...extraHeldRows,
      row('short', 'k-a', 'short', { approved: 12 }),
      row('mixed', 'k-a', 'mixed', { rejected: 4 }),
      row('ceiling', 'k-a', 'never', { neverWhy: 'ceiling' }),
      row('audience', 'k-a', 'never', { neverWhy: 'audience' }),
      row('none', 'k-a', 'none', { approved: 0, since: null }),
      row('bready', 'k-b', 'ready'),
    ],
    mandates: [
      mandate('m-yes'),
      mandate('m-no', { refuses: true, ceiling: null, label: 'Nothing social for A' }),
      mandate('m-b', { clientId: 'k-b', label: 'Only for B', revision: 2 }),
    ],
  };
}

export function graduationScreen(...extraHeldRows: GraduationRowView[]) {
  const BODY = initialRegion(extraHeldRows);
  const opened: Mounted[] = [];

  async function open(refuse?: RegExp, opening: Opening = {}) {
    const { sent, fetch, stepUp } = screenReplies(BODY, refuse, opening);
    const screen = (businessKey = 'alpha', grantKey = 'alpha:a@x:0'): ReactElement => (
      <StepUpContext.Provider value={stepUp}>
        <ConnectionsScreen
          client={new OperationsClient({ origin: '', businessKey, signedIn: true, fetch })}
          grantKey={grantKey}
          {...(opening.rollup === undefined ? {} : { rollup: opening.rollup })}
          now={() => NOW}
        />
      </StepUpContext.Provider>
    );
    const page = await mount(screen());
    opened.push(page);
    await tick();
    // The application builds a new client for a stepped-up sign-in.
    const signInAgain = async (): Promise<void> => {
      await page.render(screen());
      await tick();
    };
    // Another business, or another person in the same one: a new client and grant.
    const as = async (businessKey: string, grantKey: string): Promise<void> => {
      await page.render(screen(businessKey, grantKey));
      await tick();
    };
    return { page, sent, signInAgain, as };
  }

  return { BODY, opened, open };
}

export const steppedUp = async () =>
  await Promise.resolve({ ok: true as const, sessionId: 'stepped' });

/** Fill the standing approval form with the one approval the cases file. */
export async function fillApproval(page: Mounted): Promise<void> {
  await page.type('[data-mandate-label]', 'Approve posts');
  await page.choose('[data-mandate-scope]', 'social.ready');
  await page.type('[data-mandate-ceiling]', '500');
  await page.type('[data-mandate-expiry]', '2026-10-31');
}

/** Enter a code in the open step-up prompt and confirm it. */
export async function stepUpWith(page: Mounted, code = '123456'): Promise<void> {
  await page.type('[data-step-up="code"]', code);
  await page.click('[data-step-up="confirm"]');
  await tick();
}

/**
 * File the one approval with its answer held, take the region down and up
 * again, and hand back the page with that filing still in flight.
 */
export async function fileAcrossAnOutage() {
  const followers = new Set<() => void>();
  const rollup: RollupFloor = {
    follow: (refresh) => {
      followers.add(refresh);
      return () => {
        followers.delete(refresh);
      };
    },
  };
  let outage = false;
  const { fetch, filings, release } = filingReplies(() => outage);
  const client = new OperationsClient({ origin: '', businessKey: 'alpha', signedIn: true, fetch });
  const page = await mount(
    <GraduationRegion client={client} grantKey="alpha:person-a" rollup={rollup} />,
  );
  await tick();
  await page.type('[data-mandate-label]', 'Approve posts');
  await page.type('[data-mandate-ceiling]', '500');
  await page.type('[data-mandate-expiry]', '2030-10-31');
  await page.click('[data-mandate-add]');
  await tick();
  expect(filings).toHaveLength(1);

  outage = true;
  await act(() => {
    for (const refresh of followers) refresh();
  });
  await tick();
  expect(page.find('[data-outcome="unavailable"]')).not.toBeNull();
  outage = false;
  await page.click('[data-outcome="unavailable"] button');
  await tick();
  return { page, filings, release };
}
