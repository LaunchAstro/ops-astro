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
// login, or gives it a new password, and shows that password once, before it
// is set, to be written on paper: it is kept nowhere, and the database is sent its SCRAM
// verifier. An address off a loopback must ask for TLS, as the verifier crosses it.
// `renew` therefore refuses anywhere but at a real terminal.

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
        where i.kind = 'email' and i.review_state = 'confirmed' and i.retired_at is null
          and lower(i.value) = lower($1)`,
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
    // What failed for the owner named before says nothing of this one.
    await execute('update ops.owner_recovery_worker set failed = null');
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
    // A hosted administrator is no superuser and holds a role it made with ADMIN OPTION alone
    // (20261005063514): to end the login's connections it must have what the login itself has,
    // which is nothing. Only where that is missing, so a superuser is granted nothing.
    await execute(
      `do $$ begin if not pg_catalog.pg_has_role(current_user, '${RECOVERY_LOGIN}', 'USAGE')
         then execute pg_catalog.format('grant ${RECOVERY_LOGIN} to %I with inherit true, set false',
           current_user); end if; end $$`,
    );
  });
}

/** Whether every connection still open under the old password was ended. Never throws. */
async function endOldConnections(admin: Admin): Promise<boolean> {
  try {
    const rows = await admin.execute<{ readonly ended: boolean }>(
      'select pg_terminate_backend(pid) as ended from pg_stat_activity where usename = $1',
      [RECOVERY_LOGIN],
    );
    return rows.every((row) => row.ended);
  } catch {
    return false;
  }
}

/**
 * `renew`, in an order that never leaves the owner without a paper that works:
 * the new password is shown and written down before anything is changed, and the
 * old paper is kept until the new one stands. Stopped anywhere, one of the two
 * works, and what is said names what to do with each.
 */
export async function renew(
  admin: Admin,
  show: (password: string) => Promise<void>,
  tell: (line: string) => void,
): Promise<number> {
  const password = paperPassword();
  await show(password);
  try {
    await renewRecoveryLogin(admin, password);
  } catch {
    tell(
      'It is not known whether the new password stands: the database refused or did not answer.',
    );
    tell('KEEP BOTH PAPERS, one of them works. Run "check" with the new one: let in, it stands.');
    tell('Refused proves nothing yet, as the pooler may lag behind: destroy neither. Run "renew"');
    tell('again until it says "Made". Both of these are then old papers: try each with "old".');
    return 1;
  }
  tell('Made: the new password stands. Now run "check" with the new paper in your hand.');
  if (!(await endOldConnections(admin))) {
    tell('A connection opened with the old password may still stand, and could ask for a reset.');
    tell('Run "renew" again within the hour; if this comes again, have the database restarted.');
  }
  tell('Keep the old paper until the command, run with "old", has said that it is refused.');
  return 0;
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

/** Whether `address` is a loopback's, or asks for TLS once and in one way. */
export function asksForTls(address: string): boolean {
  const url = URL.parse(address);
  if (url === null) return false;
  const modes = url.searchParams.getAll('sslmode');
  if (url.searchParams.has('ssl') || url.searchParams.has('host')) return false;
  if (modes.length === 0) return ['127.0.0.1', '[::1]'].includes(url.hostname);
  return modes.length === 1 && ['require', 'verify-ca', 'verify-full'].includes(modes[0] ?? '');
}

const say = (line: string): void => void process.stderr.write(`${line}\n`);

/** On the terminal's other screen, so nothing of it stays in the window's history; Enter ends it. */
async function showOnce(password: string): Promise<void> {
  process.stderr.write(`\u001B[?1049h\u001B[H`);
  say('The new recovery password. Write it on a new paper for envelope A, and keep the old one.');
  say('Nothing is changed until you press Enter:\n');
  say(`    ${password}\n`);
  await new Promise<void>((resolve) => {
    process.stdin.once('data', () => resolve());
  });
  process.stdin.pause();
  process.stderr.write('\u001B[2J\u001B[?1049l');
}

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
  if (!asksForTls(address)) {
    say('DATABASE_ADMIN_URL does not require TLS (add ?sslmode=require or stricter).');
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
    return await renew(admin, showOnce, say);
  } catch {
    // What was thrown can carry the address.
    say('The database refused or did not answer. Nothing is known to have changed; run it again.');
    return 1;
  } finally {
    await admin.close();
  }
}

if (process.argv[1] === import.meta.filename) process.exitCode = await main(process.argv.slice(2));
