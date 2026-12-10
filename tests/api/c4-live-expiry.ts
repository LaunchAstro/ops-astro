// SPDX-License-Identifier: AGPL-3.0-only

import { expect, vi } from 'vitest';
import { tokenFor } from './fixture.ts';
import { carriesOnly, count, sleep, within, type Joined } from './c4-live-support.ts';

interface ExpiryProof {
  readonly subject: string;
  readonly named: readonly string[];
  readonly open: (token: string) => Promise<Joined>;
  readonly afterExpiry: () => Promise<void>;
}

/** A slow join succeeds before expiry; expiry closes each admitted topic once. */
export async function assertStreamSessionExpiry({
  subject,
  named,
  open,
  afterExpiry,
}: ExpiryProof): Promise<void> {
  const signedAt = Math.ceil(Date.now() / 1_000) * 1_000;
  // Only Date is pinned. Signing, database work and stream rechecks run in real time.
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    vi.setSystemTime(signedAt);
    const short = await tokenFor(subject, { expiresIn: 1 });
    // A loaded runner can take longer than the token's lifetime before admission.
    await sleep(1_100);
    const brief = await open(short);
    expect(brief.status, 'a live bearer joins however slow the runner').toBe(200);
    await within(
      2_000,
      () => named.every((name) => count(brief, 'resync', name) === 1),
      'every topic joined before expiry',
    );
    expect(brief.ended).toBe(false);

    vi.setSystemTime(signedAt + 1_000);
    await within(4_000, () => brief.ended, 'the expired session closed');
    for (const name of named) expect(count(brief, 'closed', name)).toBe(1);
    expect(brief.heard.filter((h) => h.event === 'closed')).toHaveLength(named.length);
    expect(brief.heard.at(-1)?.event).toBe('closed');
    await afterExpiry();
    expect(brief.heard.filter((h) => h.event === 'invalidate')).toEqual([]);
    carriesOnly(brief, named);

    const expired = await open(short);
    expect(expired.status).toBe(401);
    expect(expired.refusal).toMatchObject({ refused: true, code: 'AUTH_SESSION_EXPIRED' });
  } finally {
    vi.useRealTimers();
  }
}
