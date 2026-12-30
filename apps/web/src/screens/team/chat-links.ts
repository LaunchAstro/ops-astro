// SPDX-License-Identifier: AGPL-3.0-only
import type { ChatPageProps, TeamMessage } from '@launchastro/ui';
import { pathTo } from '../../routes.ts';

export function threadAddress(address: URL, id: string | null): string {
  const next = new URL(address);
  if (id === null) next.searchParams.delete('thread');
  else next.searchParams.set('thread', id);
  next.hash = '';
  return `${next.pathname}${next.search}`;
}

/** The reply thread an address opens, or the one its linked message is in, and how to open another. */
export function threadProps(
  address: URL,
  navigate: (path: string) => void,
  messages: readonly TeamMessage[] = [],
): Pick<ChatPageProps, 'threadId' | 'onThread'> {
  return {
    threadId:
      address.searchParams.get('thread') ??
      messages.find((one) => one.id === address.hash.slice(1))?.parentId ??
      null,
    onThread: (id) => navigate(threadAddress(address, id)),
  };
}

export function messageAddress(origin: string, conversation: string, message: TeamMessage): string {
  const address = new URL(pathTo('agency:chat'), origin);
  address.searchParams.set('conversation', conversation);
  if (message.parentId) address.searchParams.set('thread', message.parentId);
  address.hash = message.id;
  return address.href;
}
