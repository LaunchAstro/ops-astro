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
  readonly putAwayOn: unknown;
}

function useTold(client: OperationsClient, grantKey: string) {
  const [told, setTold] = useState<Told | null>(null);
  const desk = useDesk(ownerOf(client, grantKey));
  useEffect(() => {
    const tag = desk.read();
    void readOpeningPreferences(client, grantKey).then((answer) => {
      if (!desk.draws(tag) || !('value' in answer)) return answer;
      const { preferences, secondFactor } = answer.value;
      const stored = isRecord(preferences) ? preferences[PUT_AWAY] : undefined;
      setTold((before) => ({
        client,
        missing: secondFactor === false,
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
  const asks = told?.client === client && told.missing && told.putAwayOn !== today();
  return { asks, putAway };
}

export function TwoFactorBar(props: {
  readonly client: OperationsClient;
  readonly grantKey: string;
  readonly navigate: (path: string) => void;
}): ReactElement | null {
  const { asks, putAway } = useTold(props.client, props.grantKey);
  if (!asks) return null;
  const open = (): void => {
    if (!showAuthenticatorCard())
      props.navigate(`${pathTo('agency:settings')}${AUTHENTICATOR_HASH}`);
  };
  return (
    <div data-two-factor-bar>
      <Banner
        lead="Protect your login:"
        action={
          <Button size="sm" onClick={open}>
            Set it up
          </Button>
        }
        onDismiss={putAway}
        dismissLabel="Put away until tomorrow"
      >
        set up two-factor sign-in.
      </Banner>
    </div>
  );
}
