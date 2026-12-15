// SPDX-License-Identifier: AGPL-3.0-only
//
// AW-04 (U10; U7-SCORE's fourth fork): the drawer's allowance line, named
// the AI chat budget since paid chat replies hold against it (#1508).
// The Agent tab is a plain chat, so the line shows only when the business's
// budget is nearly used (a tenth or less left) or used up; with budget to
// spare it draws nothing. It reads `conversation.allowance`, the team's
// only, since the budget is the business's. It is read again each time a
// reply settles in the tab, so the line comes as soon as the spend runs the
// budget low. A refused or unavailable read draws no line: the line informs,
// and the broker's own check under the cap is what refuses a reply, in its
// own words in the tab.

import { useLiveRefresh } from '../data/live-refresh.ts';
import { useEffect, useState, type ReactElement } from 'react';
import type {
  AllowanceResult,
  PlanningAllowanceView,
} from '../../../../packages/core-wire/src/index.ts';
import type { Chat } from '../assistant/chats.ts';
import { isRefusal, isUnavailable, type OperationsClient } from '../operations/client.ts';

export interface AllowanceLineProps {
  readonly client: OperationsClient;
  /** The selected tab: each tab reads its own figures, two blank ones included. */
  readonly tab: string;
  /** The selected tab's conversation, or null before its first message. */
  readonly conversationId: string | null;
  /** How many of the tab's messages have settled: a new one reads the line again. */
  readonly settled: number;
}

/** A read's figures with the client, tab and conversation they were read for. */
interface Held {
  readonly client: OperationsClient;
  readonly tab: string;
  readonly conversationId: string | null;
  readonly allowance: PlanningAllowanceView | null;
}

const money = (minor: number, currency: string): string =>
  `${currency} ${(minor / 100).toFixed(2)}`;

/** The line's words when the budget is low or used up; null while there is budget to spare. */
function words(allowance: PlanningAllowanceView): string | null {
  const { currency, leftMinor, limitMinor } = allowance;
  if (leftMinor <= 0) {
    return "The AI chat budget is used up, so the agent can't answer until it is raised.";
  }
  if (leftMinor * 10 > limitMinor) return null;
  return `The AI chat budget is nearly used: ${money(leftMinor, currency)} left of ${money(limitMinor, currency)}.`;
}

export function AllowanceLine(props: AllowanceLineProps): ReactElement | null {
  const { client, tab, conversationId, settled } = props;
  // The figures are the conversation's they were read for: another tab's, still
  // held while this one's read is out, are never called "This conversation".
  const [held, setHeld] = useState<Held | null>(null);
  const [liveVersion, setLiveVersion] = useState(0);
  useLiveRefresh(client, tab, 'allowance', () => {
    setLiveVersion((n) => n + 1);
  });

  useEffect(() => {
    let current = true;
    const body = conversationId === null ? {} : { conversationId };
    const load = async (): Promise<void> => {
      const answer = await client.read<AllowanceResult>('conversation.allowance', body);
      if (!current) return;
      const allowance = isRefusal(answer) || isUnavailable(answer) ? null : answer.value.allowance;
      setHeld({ client, tab, conversationId, allowance });
    };
    void load();
    return () => {
      current = false;
    };
    // `settled` is read by no line here: it is the reload's trigger.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [client, tab, conversationId, settled, liveVersion]);
  const own = held?.client === client && held.tab === tab && held.conversationId === conversationId;
  const allowance = own ? held.allowance : null;
  const line = allowance === null ? null : words(allowance);
  if (line === null) return null;
  return (
    <p className="aip__msg aip__msg--note" data-assistant="allowance">
      {line}
    </p>
  );
}

/** The tab's allowance line, read again as each of its answers settles. */
export function allowanceFor(client: OperationsClient, chat: Chat | undefined): ReactElement {
  // Every message but the person's own is a settled answer: a reply, a note or a failure.
  const settled =
    chat?.messages.filter((line) => line.role !== 'user' && line.writing !== true).length ?? 0;
  const conversationId = chat?.conversationId ?? null;
  return (
    <AllowanceLine
      client={client}
      tab={chat?.key ?? ''}
      conversationId={conversationId}
      settled={settled}
    />
  );
}
