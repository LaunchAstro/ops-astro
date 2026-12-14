// SPDX-License-Identifier: AGPL-3.0-only
//
// How custody turns a listed destination into the addresses its socket may
// take (AW-01): one lookup, bounded by the call's own signal, every answer
// checked against the metadata, link-local and unspecified addresses, and a
// pinned lookup so the socket never asks again (DNS rebinding).

import { lookup as systemLookup } from 'node:dns/promises';
import type { LookupAddress } from 'node:dns';
import { BlockList, isIP, type LookupFunction } from 'node:net';

/** The same hosts by address, IPv4-mapped IPv6 spellings included (BlockList matches those against the IPv4 rules). */
const FORBIDDEN_ADDRESS = new BlockList();
FORBIDDEN_ADDRESS.addSubnet('169.254.0.0', 16, 'ipv4');
FORBIDDEN_ADDRESS.addAddress('0.0.0.0', 'ipv4');
FORBIDDEN_ADDRESS.addSubnet('fe80::', 10, 'ipv6');
FORBIDDEN_ADDRESS.addAddress('fd00:ec2::254', 'ipv6');
FORBIDDEN_ADDRESS.addAddress('::', 'ipv6');

/** Anything that is not an address is forbidden too: a resolver's answer is data, not trust. */
export function forbiddenAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 0) return true;
  return FORBIDDEN_ADDRESS.check(address, family === 4 ? 'ipv4' : 'ipv6');
}

/** A URL's hostname as an address, when it is one: IPv6 literals lose their brackets. */
export const literalOf = (hostname: string): string | undefined => {
  const bare = hostname.startsWith('[') ? hostname.slice(1, -1) : hostname;
  return isIP(bare) === 0 ? undefined : bare;
};

/** How a listed name becomes addresses. The system lookup unless a test supplies one. */
export type Resolve = (
  hostname: string,
) => Promise<readonly { readonly address: string; readonly family: number }[]>;

export const resolveBySystem: Resolve = async (hostname) =>
  await systemLookup(hostname, { all: true, order: 'verbatim' });

/** The work, or the signal's reason once it aborts. The listener goes when the race ends. */
async function within<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  const done = new AbortController();
  const aborted = new Promise<never>((_resolve, reject) => {
    signal.addEventListener(
      'abort',
      () => {
        reject(signal.reason);
      },
      { once: true, signal: done.signal },
    );
  });
  try {
    return await Promise.race([work, aborted]);
  } finally {
    done.abort();
  }
}

/**
 * The addresses the socket may take, every one checked: none when any is
 * forbidden or the lookup fails, and `timeout` when the request's time ran out
 * first, since the lookup is part of the call.
 */
export async function checkedAddresses(
  url: URL,
  resolve: Resolve,
  signal: AbortSignal,
): Promise<readonly LookupAddress[] | 'timeout'> {
  const literal = literalOf(url.hostname);
  let addresses: readonly LookupAddress[];
  try {
    addresses =
      literal === undefined
        ? await within(resolve(url.hostname), signal)
        : [{ address: literal, family: isIP(literal) }];
  } catch {
    return signal.aborted ? 'timeout' : [];
  }
  return addresses.some((entry) => forbiddenAddress(entry.address)) ? [] : addresses;
}

/** A lookup that answers only with the checked addresses: the socket never resolves the name again. */
export const pinnedTo =
  (addresses: readonly LookupAddress[]): LookupFunction =>
  (_hostname, options, callback) => {
    const [first] = addresses;
    if (options.all === true) callback(null, [...addresses]);
    else if (first !== undefined) callback(null, first.address, first.family);
  };
