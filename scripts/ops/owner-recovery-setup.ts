// SPDX-License-Identifier: AGPL-3.0-only
//
// Setting up the named owner's way back (#4075), by the owner's own hand with
// the administrator's connection:
//
//   DATABASE_ADMIN_URL=… node scripts/ops/owner-recovery-setup.ts name <email>
//   DATABASE_ADMIN_URL=… node scripts/ops/owner-recovery-setup.ts renew
//
// `name` names the one active owner with that confirmed address and prints
// the digest the installed command's settings need. `renew` makes the recovery
// login, or gives it a new password, and shows that password once, to be
// written on paper: it is kept nowhere, and the database is sent its SCRAM
// verifier. `renew` therefore refuses anywhere but at a real terminal.

import { createHash, randomBytes } from 'node:crypto';
import { connectAsAdmin, type AdminConnection } from '../../packages/core-records/src/index.ts';
import { scramVerifier } from './staging-logins.ts';

const GROUP = 'ops_astro_owner_recovery';
export const RECOVERY_LOGIN = 'ops_astro_owner_recovery_login';

type Admin = Pick<AdminConnection, 'execute' | 'transaction'>;

/** The one active owner whose confirmed address is `email`, named; else why not. */
export async function nameTheOwner(
  admin: Admin,
  email: string,
): Promise<{ readonly subjectDigest: string } | { readonly refused: string }> {
  return await admin.transaction(async (execute) => {
    const rows = (await execute(
      `select distinct l.business_id, m.person_id, l.id as login_id, l.subject
         from public.person_identifiers i
         join public.memberships m on m.business_id = i.business_id
          and m.person_id = i.person_id and m.active and m.role_key = 'owner'
         join public.person_logins pl on pl.business_id = m.business_id
          and pl.person_id = m.person_id and pl.active
         join public.logins l on l.business_id = pl.business_id and l.id = pl.login_id
          and l.provider = 'supabase'
        where i.kind = 'email' and i.review_state = 'confirmed' and lower(i.value) = lower($1)`,
      [email.trim()],
    )) as readonly {
      readonly business_id: string;
      readonly person_id: string;
      readonly login_id: string;
      readonly subject: string;
    }[];
    const [owner] = rows;
    if (owner === undefined) return { refused: 'No active owner has that confirmed address.' };
    if (rows.length > 1) return { refused: 'More than one owner login has that address.' };
    await execute(
      `insert into ops.owner_recovery (business_id, person_id, login_id) values ($1, $2, $3)
       on conflict (singleton) do update set business_id = excluded.business_id,
         person_id = excluded.person_id, login_id = excluded.login_id, named_at = clock_timestamp()`,
      [owner.business_id, owner.person_id, owner.login_id],
    );
    return { subjectDigest: createHash('sha256').update(owner.subject, 'utf8').digest('hex') };
  });
}

/**
 * The recovery login with `password`: no power but to take its one group by
 * name, one connection at a time, and no statement over ten seconds. The only
 * text put into a statement is a verifier, whose alphabet cannot end a literal.
 */
export async function renewRecoveryLogin(admin: Admin, password: string): Promise<void> {
  await admin.transaction(async (execute) => {
    await execute(
      `do $$ begin if not exists (select 1 from pg_roles where rolname = '${RECOVERY_LOGIN}')
         then create role ${RECOVERY_LOGIN} login nosuperuser nocreatedb nocreaterole
           nobypassrls noreplication noinherit; end if; end $$`,
    );
    await execute(
      `alter role ${RECOVERY_LOGIN} with login noinherit connection limit 1
         password '${scramVerifier(password)}'`,
    );
    await execute(`alter role ${RECOVERY_LOGIN} set statement_timeout = '10s'`);
    await execute(`alter role ${RECOVERY_LOGIN} set idle_in_transaction_session_timeout = '10s'`);
    await execute(`grant ${GROUP} to ${RECOVERY_LOGIN} with inherit false`);
  });
}

/** Thirty letters and figures in fives, none easily taken for another, about 148 bits. */
export function paperPassword(random: (size: number) => Buffer = randomBytes): string {
  const letters = 'abcdefghjkmnpqrstuvwxyz23456789';
  const picked: string[] = [];
  while (picked.length < 30) {
    // Bytes past the last whole multiple are thrown away, so every letter is as likely.
    for (const byte of random(64)) {
      if (byte < 248 && picked.length < 30) picked.push(letters[byte % 31] as string);
    }
  }
  return (picked.join('').match(/.{5}/gu) ?? []).join('-');
}

const say = (line: string): void => void process.stderr.write(`${line}\n`);

async function main(args: readonly string[]): Promise<number> {
  const [step, email] = args;
  const naming = step === 'name' && email !== undefined && args.length === 2;
  if (!naming && !(step === 'renew' && args.length === 1)) {
    say('Say "name <email>" or "renew".');
    return 2;
  }
  const address = process.env['DATABASE_ADMIN_URL'] ?? '';
  if (address === '') {
    say('DATABASE_ADMIN_URL is not set.');
    return 2;
  }
  if (!naming && !(process.stdin.isTTY && process.stderr.isTTY)) {
    say('Run "renew" at a real terminal: it shows a password once.');
    return 2;
  }
  const admin = connectAsAdmin(address, { source: 'admin' });
  try {
    if (naming) {
      const named = await nameTheOwner(admin, email);
      say('refused' in named ? named.refused : `Named. subjectDigest: ${named.subjectDigest}`);
      return 'refused' in named ? 1 : 0;
    }
    const password = paperPassword();
    await renewRecoveryLogin(admin, password);
    // The other screen, so nothing of it stays in the window's history.
    process.stderr.write(`\u001B[?1049h\u001B[H`);
    say('The new recovery password. Write it on the paper for envelope A, then press Enter:\n');
    say(`    ${password}\n`);
    await new Promise<void>((resolve) => {
      process.stdin.once('data', () => resolve());
    });
    process.stdin.pause();
    process.stderr.write('\u001B[2J\u001B[?1049l');
    say('Made. The old one no longer works. Now run "check" with the paper in your hand.');
    return 0;
  } catch {
    // What was thrown can carry the address.
    say('The database refused or did not answer. Nothing is known to have changed; run it again.');
    return 1;
  } finally {
    await admin.close();
  }
}

if (process.argv[1] === import.meta.filename) process.exitCode = await main(process.argv.slice(2));
