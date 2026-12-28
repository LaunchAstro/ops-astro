// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// #684, #1443: a money write held for a step-up goes once, on the new sign-in's client. A
// client the screen rebuilds on the old sign-in meanwhile, before or after the code is
// checked, sends nothing: the old sign-in's cookie is being cleared.

import { act, useState } from 'react';
import { afterEach, expect, it } from 'vitest';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { StepUpContext, useMoneyCommand } from '../../apps/web/src/records/use-money-command.ts';
import { StepUpPrompt } from '../../apps/web/src/views/step-up-prompt.tsx';
import { mount, unmountAll } from './perspective-support.tsx';

afterEach(unmountAll);

const unset = (): void => {};
const unused = (_client: OperationsClient): void => {};

function Money({ client }: { readonly client: OperationsClient }) {
  const command = useMoneyCommand(client);
  const save = () =>
    command.run((to) =>
      to.mutate('budget.set_planning_cap', { limitMinor: 7500, fromLimitMinor: 5000 }),
    );
  return (
    <>
      <button data-send="" onClick={save}>
        Save
      </button>
      {command.stepUp === null ? null : <StepUpPrompt ask={command.stepUp} />}
    </>
  );
}

/** A client on one sign-in: only the stepped-up one is let through. */
const clientFor = (sessionId: string, sent: string[]): OperationsClient =>
  new OperationsClient({
    origin: '',
    businessKey: 'alpha',
    signedIn: true,
    sessionId,
    fetch: () => {
      sent.push(sessionId);
      return Promise.resolve(
        sessionId === 'stepped-up'
          ? Response.json({ recordId: null, revision: null, detail: {} })
          : Response.json(
              { refused: true, code: 'STEP_UP_REQUIRED', names: [], fixes: [] },
              { status: 403 },
            ),
      );
    },
  });

/** A form whose client the test replaces, and whose code check ends when the test says. */
async function form(before: string) {
  const sent: string[] = [];
  const clientOn = (sessionId: string) => clientFor(sessionId, sent);
  let pass = unset;
  const checked = new Promise<void>((resolve) => {
    pass = resolve;
  });
  let use = unused;
  function Screen() {
    const [client, setClient] = useState(() => clientOn(before));
    use = setClient;
    const stepUp = async () => {
      await checked;
      return { ok: true as const, sessionId: 'stepped-up' };
    };
    return (
      <StepUpContext.Provider value={stepUp}>
        <Money client={client} />
      </StepUpContext.Provider>
    );
  }
  const view = await mount(<Screen />);
  await view.click('[data-send]');
  await view.type('[data-step-up="code"]', '123456');
  await view.click('[data-step-up="confirm"]');
  expect(sent).toEqual([before]);
  return {
    sent,
    rebuild: async (sessionId: string) =>
      await act(async () => {
        use(clientOn(sessionId));
        await Promise.resolve();
      }),
    pass: async () =>
      await act(async () => {
        pass();
        await checked;
      }),
  };
}

it('a client rebuilt on the old sign-in while the code is checked does not take the resend', async () => {
  const { sent, rebuild, pass } = await form('first');
  await rebuild('first');
  await pass();
  expect(sent).toEqual(['first']);
  await rebuild('stepped-up');
  expect(sent).toEqual(['first', 'stepped-up']);
});

it('a client rebuilt on the old sign-in after the code passed does not take the resend', async () => {
  const { sent, rebuild, pass } = await form('first');
  await pass();
  await rebuild('first');
  expect(sent).toEqual(['first']);
  await rebuild('stepped-up');
  await rebuild('stepped-up');
  expect(sent).toEqual(['first', 'stepped-up']);
});

it('the new sign-in drawn before the check returns still gets the one resend', async () => {
  const { sent, rebuild, pass } = await form('first');
  await rebuild('stepped-up');
  await pass();
  expect(sent).toEqual(['first', 'stepped-up']);
});
