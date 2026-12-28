// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: First-password link owed and mailed: a made login owes one link, mailed once through custody as a 72-hour token kept as its hash; replays, ended logins, a shut gate and an inactive worker get none
/* eslint-disable max-lines-per-function -- each case keeps its steps in one place */
//
// An invited login's first password, from the provider's make to the mail.
// When the endings loop makes an accepted login at the provider, that login
// is owed one link to set its first password, a teammate's and a client's
// alike; a held address, an ended login and a second settle owe none. The
// mail unit's pass, as the business's worker, mints the link's token (kept
// as its SHA-256 alone, 72 hours) and mails one link through the broker's
// `email.send`, with its attempt recorded; a second pass mints and mails
// nothing, and nothing token-shaped is kept.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { as, c, codeOf, noDatabase, useClientLoginWorld, w } from './c39-c-world.ts';
import {
  attemptsOf,
  clientAccepted,
  heardFor,
  linksOf,
  made,
  maker,
  pass,
  mailedLinkIn,
  sha256,
  teamAccepted,
  tokensOf,
  workerOf,
} from './first-password-world.ts';

useClientLoginWorld();

/** The installation set to real data with its items open, or back, past the one-way trigger. */
async function installation(mode: 'real' | 'made-up'): Promise<void> {
  await w.db.admin.execute('alter table ops.installation disable trigger installation_one_way');
  await w.db.admin.execute('update ops.installation set mode = $1', [mode]);
  await w.db.admin.execute('alter table ops.installation enable trigger installation_one_way');
}

afterEach(async () => {
  vi.restoreAllMocks();
  if (!noDatabase) await installation('made-up');
});

/** Everything the link's rows and their attempts hold, as text. */
async function keptText(login: string): Promise<string> {
  const rows = await w.db.admin.execute<{ row: string }>(
    `select to_jsonb(t)::text as row from password_reset_tokens t where t.login_id = $1
     union all
     select to_jsonb(a)::text from first_password_link_attempts a
       join password_reset_tokens t on t.business_id = a.business_id and t.id = a.token_id
      where t.login_id = $1
     union all
     select to_jsonb(f)::text from first_password_links f where f.login_id = $1`,
    [login],
  );
  return rows.map((one) => one.row).join('\n');
}

describe.skipIf(noDatabase)('the first-password link an invited login is owed', () => {
  it("owes a teammate's login one link once the provider made it, and a second settle owes none", async () => {
    const team = await teamAccepted();
    expect(await linksOf(team)).toBe(0);
    await made(team);
    expect(await linksOf(team)).toBe(1);
    await made(team, maker().provider, 0);
    expect(await linksOf(team)).toBe(1);
  });

  it("owes a client's login one link once the provider made it", async () => {
    const client = await clientAccepted();
    await made(client);
    expect(await linksOf(client)).toBe(1);
  });

  it('owes nothing to a login whose address the provider holds under another user', async () => {
    const team = await teamAccepted();
    await made(team, maker('taken').provider);
    expect(await linksOf(team)).toBe(0);
  });

  it('owes nothing to a login ended before the provider made it, nor to one whose make lands after its ending', async () => {
    const before = await clientAccepted();
    expect(codeOf(await as(c.admin, 'client_login.revoke', { clientId: before.clientId }))).toBe(
      'applied',
    );
    await made(before);
    expect(await linksOf(before)).toBe(0);

    const late = await teamAccepted();
    const answers = maker();
    const making = made(late, {
      ...answers.provider,
      createUser: async (subject, email) => {
        expect(codeOf(await as(c.admin, 'access.end', { holderId: late.personId }))).toBe(
          'applied',
        );
        return await (answers.provider.createUser?.(subject, email) ??
          Promise.resolve({ ok: false, fault: 'unreachable' }));
      },
    });
    await making;
    expect(answers.asked).toStrictEqual([late.subject]);
    expect(await linksOf(late)).toBe(0);
  });
});

/** A worker, after a pass of its own has mailed every link earlier cases left owed. */
async function drained(): Promise<string> {
  const worker = await workerOf();
  expect(await pass(worker)).toMatchObject({ ok: true });
  return worker;
}

describe.skipIf(noDatabase)('the mail that carries the first-password link', () => {
  it('mails one link to the invited address and keeps its token as a hash alone, for 72 hours; the next pass sends nothing', async () => {
    const worker = await drained();
    const team = await teamAccepted();
    await made(team);
    const from = w.provider.received.length;
    const printed: string[] = [];
    for (const stream of ['log', 'error', 'warn', 'info'] as const) {
      vi.spyOn(console, stream).mockImplementation((...args: unknown[]) => {
        printed.push(args.map(String).join(' '));
      });
    }
    expect(await pass(worker)).toStrictEqual({ ok: true, emails: 1 });
    vi.restoreAllMocks();
    const heard = heardFor(team.address, from);
    expect(heard).toHaveLength(1);
    const { link, token } = mailedLinkIn(heard[0]);
    expect(token, link).toMatch(/^[\w-]{43}$/u);
    expect(await tokensOf(team)).toStrictEqual([{ hours: 72, spent: false, hash: sha256(token) }]);
    expect(await attemptsOf(team)).toStrictEqual(['asked', 'accepted']);
    expect(await keptText(team.login)).not.toContain(token);
    expect(printed.join('\n')).not.toContain(token);
    expect(w.custody.stderr()).not.toContain(token);

    expect(await pass(worker)).toStrictEqual({ ok: true, emails: 0 });
    expect(heardFor(team.address, from)).toHaveLength(1);
    expect(await tokensOf(team)).toHaveLength(1);
  });

  it("mails a client's login its link the same way", async () => {
    const worker = await drained();
    const client = await clientAccepted();
    await made(client);
    const from = w.provider.received.length;
    expect(await pass(worker)).toStrictEqual({ ok: true, emails: 1 });
    expect(mailedLinkIn(heardFor(client.address, from)[0]).token).toMatch(/^[\w-]{43}$/u);
  });

  it('mints and mails nothing for a login ended after it was owed its link', async () => {
    const worker = await drained();
    const team = await teamAccepted();
    await made(team);
    expect(await linksOf(team)).toBe(1);
    expect(codeOf(await as(c.admin, 'access.end', { holderId: team.personId }))).toBe('applied');
    const client = await clientAccepted();
    await made(client);
    expect(codeOf(await as(c.admin, 'client_login.revoke', { clientId: client.clientId }))).toBe(
      'applied',
    );
    const from = w.provider.received.length;
    expect(await pass(worker)).toStrictEqual({ ok: true, emails: 0 });
    expect(heardFor(team.address, from)).toStrictEqual([]);
    expect(heardFor(client.address, from)).toStrictEqual([]);
    expect(await tokensOf(team)).toStrictEqual([]);
    expect(await tokensOf(client)).toStrictEqual([]);
  });

  it("mails a client's login nothing while the first-client gate holds, and its one link once it lets it", async () => {
    const worker = await drained();
    const client = await clientAccepted();
    await made(client);
    const from = w.provider.received.length;
    await installation('real');
    expect(await pass(worker)).toStrictEqual({ ok: true, emails: 0 });
    expect(await tokensOf(client)).toStrictEqual([]);
    await installation('made-up');
    expect(await pass(worker)).toStrictEqual({ ok: true, emails: 1 });
    expect(heardFor(client.address, from)).toHaveLength(1);
  });

  it('mints and mails nothing as a worker that is no longer active', async () => {
    await drained();
    const team = await teamAccepted();
    await made(team);
    const worker = await workerOf();
    await w.db.admin.execute(
      'update actors set active = false, deactivated_at = now() where id = $1',
      [worker],
    );
    expect(await pass(worker)).toStrictEqual({ ok: false, code: 'WORKER_REQUIRED' });
    expect(await tokensOf(team)).toStrictEqual([]);
  });
});
