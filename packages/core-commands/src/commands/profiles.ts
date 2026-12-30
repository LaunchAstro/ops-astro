// SPDX-License-Identifier: AGPL-3.0-only
import { payloadDigest } from '../../../core-digest/src/index.ts';
import {
  accessEndedSince,
  advisoryLock,
  ENDED_FIXES,
  INTERNAL_ROLE_KEYS,
  sessionEndedSince,
  standingOf,
  withSession,
  type Database,
  type Session,
  type TenantQuery,
  type VerifiedSubject,
} from '../../../core-records/src/index.ts';
import {
  KNOWN_PHOTOS_LIMIT,
  STAFF_IDLE_MS,
  type StaffProfile,
} from '../../../core-wire/src/index.ts';
import { admitRead } from '../reads/dispatch.ts';
import { isInternalReader } from '../reads/tasks.ts';
import { writeAuditEvent } from './audit.ts';
import { profileOf, type ProfileInput } from './profile-input.ts';
import { asCallerVisible, refuseCommand, refuseNotFound, type CommandRefusal } from './refusal.ts';

type Profile = Omit<StaffProfile, 'presence'>;
type Directory = { readonly personId: string; readonly profiles: readonly Profile[] };

const VERSION = /^[0-9a-f]{64}$/u;

/** The photo versions the caller says it holds, or undefined for a body that names none rightly. */
function knownPhotosOf(value: unknown): readonly string[] | undefined {
  const known = value ?? [];
  return Array.isArray(known) &&
    known.length <= KNOWN_PHOTOS_LIMIT &&
    known.every((one): one is string => typeof one === 'string' && VERSION.test(one))
    ? known
    : undefined;
}

/** A profile as it is answered: its photo's version named, where it has a photo. */
const versioned = ({
  version,
  ...profile
}: Profile & { readonly version: string | null }): Profile =>
  version === null ? profile : { ...profile, photoVersion: version };

/**
 * The staff directory. A photo is sent once: each comes with a version, its bytes' digest, and one
 * whose version the caller holds comes without its bytes (#3379), as every visible tab reads this
 * every 30 seconds.
 */
async function directory(
  tx: TenantQuery,
  session: Session,
  known: readonly string[],
): Promise<Directory | CommandRefusal> {
  // A member without the Team read can still view and edit their own profile.
  const team = await admitRead(tx, session, { read: 'team.list' });
  const rows = await tx.query<Profile & { readonly version: string | null }>(
    `select p.id as "personId", a.id as "actorId", p.display_name as name,
            coalesce(f.pronunciation, '') as pronunciation, coalesce(f.about, '') as about,
            case when v.version = any($4::text[]) then null else f.photo end as photo,
            v.version, f.time_zone as "timeZone"
       from public.people p
       join public.memberships m on m.business_id = p.business_id and m.person_id = p.id
         and m.active and m.role_key = any($2::text[])
       join public.actors a on a.business_id = p.business_id and a.person_id = p.id
         and a.active and a.kind = 'person'
       left join public.staff_profiles f on f.business_id = p.business_id and f.person_id = p.id
      cross join lateral (
        select encode(sha256(convert_to(f.photo, 'UTF8')), 'hex') as version) v
      where p.business_id = $1 and ($3::uuid is null or p.id = $3)
      order by p.display_name, p.id`,
    [tx.businessId, INTERNAL_ROLE_KEYS, 'refused' in team ? session.personId : null, known],
  );
  const profiles = rows.map((row) => versioned(row));
  // The same snapshot that names teammates must still include this staff member.
  if (!profiles.some((row) => row.actorId === session.actorId)) return refuseNotFound();
  return { personId: session.personId, profiles };
}

export async function listStaffProfiles(
  database: Database,
  businessId: string,
  presented: VerifiedSubject,
  body: Readonly<Record<string, unknown>>,
): Promise<(Directory & { readonly activeForMs: number }) | CommandRefusal> {
  const result = await withSession(database, businessId, presented, async (tx, session) => {
    const asked = Object.keys(body);
    const activeForMs = body['activeForMs'] === undefined ? 0 : body['activeForMs'];
    const known = knownPhotosOf(body['knownPhotos']);
    const valid =
      known !== undefined &&
      asked.every((field) => field === 'activeForMs' || field === 'knownPhotos') &&
      typeof activeForMs === 'number' &&
      Number.isInteger(activeForMs) &&
      activeForMs >= 0 &&
      activeForMs <= STAFF_IDLE_MS;
    const answer = isInternalReader(session.roleKey)
      ? valid
        ? await directory(tx, session, known)
        : refuseCommand('COMMAND_BODY_INVALID', asked, [
            'Send an empty object, or up to five minutes of remaining active time in milliseconds as activeForMs.',
            `Send knownPhotos as up to ${String(KNOWN_PHOTOS_LIMIT)} photoVersion values from an earlier answer.`,
          ])
      : refuseNotFound();
    const outcome = (await accessEndedSince(tx, session)) ?? answer;
    await writeAuditEvent(tx, {
      actorId: session.actorId,
      command: 'profile.list',
      outcome: 'refused' in outcome ? 'refused' : 'applied',
      refusalCode: 'refused' in outcome ? outcome.code : null,
      payloadDigest: payloadDigest({ person: session.personId }),
    });
    return 'refused' in outcome ? outcome : { ...outcome, activeForMs: valid ? activeForMs : 0 };
  });
  return 'refused' in result ? asCallerVisible(result) : result;
}

async function save(
  tx: TenantQuery,
  session: Session,
  fields: ProfileInput,
): Promise<{ profile: Profile }> {
  const { personId, actorId } = session;
  await tx.query(
    `update public.people set display_name = $3
      where business_id = $1 and id = $2 and display_name is distinct from $3`,
    [tx.businessId, personId, fields.name],
  );
  await tx.query(
    `insert into public.staff_profiles
       (business_id, person_id, pronunciation, about, photo, time_zone)
     values ($1, $2, $3, $4, $5, $6)
     on conflict (business_id, person_id) do update set
       pronunciation = excluded.pronunciation, about = excluded.about,
       photo = excluded.photo, time_zone = excluded.time_zone`,
    [tx.businessId, personId, fields.pronunciation, fields.about, fields.photo, fields.timeZone],
  );
  return { profile: { personId, actorId, ...fields } };
}

async function checkedProfile(
  tx: TenantQuery,
  session: Session,
  presented: VerifiedSubject,
  body: Readonly<Record<string, unknown>>,
): Promise<ProfileInput | CommandRefusal> {
  if (!isInternalReader(session.roleKey)) return refuseNotFound();
  if (await sessionEndedSince(tx, session))
    return refuseCommand('AUTH_SESSION_EXPIRED', [], ENDED_FIXES);
  // A role or login mapping may have changed while this request waited.
  const current = await standingOf(tx, presented, 'required');
  if ('refused' in current) return current;
  if (current.actorId !== session.actorId || !isInternalReader(current.roleKey))
    return refuseNotFound();
  return profileOf(body);
}

export async function saveOwnProfile(
  database: Database,
  businessId: string,
  presented: VerifiedSubject,
  body: Readonly<Record<string, unknown>>,
): Promise<{ readonly profile: Profile } | CommandRefusal> {
  const result = await withSession(database, businessId, presented, async (tx, session) => {
    // Keep the same lock order as availability.set so a concurrent sign-out
    // cannot commit between the final session check and the profile write.
    await advisoryLock(tx, tx.businessId.toLowerCase());
    const asked = await checkedProfile(tx, session, presented, body);
    await writeAuditEvent(tx, {
      actorId: session.actorId,
      command: 'profile.set',
      outcome: 'refused' in asked ? 'refused' : 'applied',
      refusalCode: 'refused' in asked ? asked.code : null,
      payloadDigest: payloadDigest('refused' in asked ? { person: session.personId } : asked),
    });
    return 'refused' in asked ? asked : await save(tx, session, asked);
  });
  return 'refused' in result ? asCallerVisible(result) : result;
}
