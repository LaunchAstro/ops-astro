// SPDX-License-Identifier: AGPL-3.0-only
//
// The line above every staff page that asks a team member to set up two-factor
// sign-in, while the login they signed in with has none. The server says so in
// the preference read each page opening shares (`opening-reads.ts`), and says
// it to staff alone; no answer, or an answer without it, draws nothing.
//
// It goes by itself once the set-up is done: the first good code gives the tab
// a new sign-in, whose client asks afresh. Put away, it stays away for the day,
// on every device, as one of the person's own preferences; a refused save
// leaves it away in this tab. It can't be put away for good.
//
// Behind a reset of the login's second step it can't be put away at all, and a
// putting-away from before does not count, until a new one stands. It is a
// reminder.

import { useEffect, useState, type ReactElement } from 'react';
import { Banner, Button } from '@launchastro/ui';
import { readOpeningPreferences } from './data/opening-reads.ts';
import { ownerOf, useDesk } from './data/owned.ts';
import { savedSince, savePreference } from './data/preference-saves.ts';
import type { OperationsClient } from './operations/client.ts';
import { pathTo } from './routes.ts';
import {
  AUTHENTICATOR_HASH,
  showAuthenticatorCard,
} from './screens/settings/authenticator-card.ts';
import { isRecord } from './session/token.ts';

const PUT_AWAY = 'twoFactor.putAwayOn';

const two = (part: number): string => String(part).padStart(2, '0');

/** The person's own calendar day, `YYYY-MM-DD`. */
function today(): string {
  const now = new Date();
  return `${String(now.getFullYear())}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
}

interface Told {
  /** The sign-in that was told: a new one is asked afresh. */
  readonly client: OperationsClient;
  readonly missing: boolean;
  /** The second step was reset for this login, and no new one stands yet. */
  readonly reset: boolean;
  readonly putAwayOn: unknown;
}

function useTold(client: OperationsClient, grantKey: string) {
  const [told, setTold] = useState<Told | null>(null);
  const desk = useDesk(ownerOf(client, grantKey));
  useEffect(() => {
    const tag = desk.read();
    void readOpeningPreferences(client, grantKey).then((answer) => {
      if (!desk.draws(tag) || !('value' in answer)) return answer;
      const { preferences, secondFactor, secondFactorReset } = answer.value;
      const stored = isRecord(preferences) ? preferences[PUT_AWAY] : undefined;
      setTold((before) => ({
        client,
        missing: secondFactor === false,
        reset: secondFactorReset === true,
        putAwayOn: savedSince(PUT_AWAY, tag) ? before?.putAwayOn : stored,
      }));
      return answer;
    });
    return () => {
      desk.drop();
    };
  }, [client, grantKey, desk]);
  const putAway = (): void => {
    const day = today();
    setTold((before) => before && { ...before, putAwayOn: day });
    void savePreference(client, PUT_AWAY, day, desk.save());
  };
  const reset = told?.reset === true;
  const asks = told?.client === client && told.missing && (reset || told.putAwayOn !== today());
  return { asks, reset, putAway };
}

export function TwoFactorBar(props: {
  readonly client: OperationsClient;
  readonly grantKey: string;
  readonly navigate: (path: string) => void;
}): ReactElement | null {
  const { asks, reset, putAway } = useTold(props.client, props.grantKey);
  if (!asks) return null;
  const open = (): void => {
    if (!showAuthenticatorCard())
      props.navigate(`${pathTo('agency:settings')}${AUTHENTICATOR_HASH}`);
  };
  return (
    <div data-two-factor-bar>
      <Banner
        lead={reset ? 'Your password alone opens your account:' : 'Protect your login:'}
        action={
          <Button size="sm" onClick={open}>
            Set it up
          </Button>
        }
        onDismiss={reset ? undefined : putAway}
        dismissLabel="Put away until tomorrow"
      >
        {reset
          ? 'your second sign-in step was reset. Set up a new one now.'
          : 'set up two-factor sign-in.'}
      </Banner>
    </div>
  );
}
