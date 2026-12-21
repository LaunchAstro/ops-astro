// SPDX-License-Identifier: AGPL-3.0-only
import type { ReactElement } from 'react';
import { StatusLine } from './status-line.tsx';
import { connectionLabel, useStaffProfiles, type ProfileFields } from '../state/staff-profiles.tsx';

/** DS-PRIM-16. People are round, clients square (DR-34). */
export interface AvatarProps {
  readonly personId?: string | null | undefined;
  /** Task comments name an actor, a separate identifier from a person. */
  readonly actorId?: string | undefined;
  /** The editor previews unsaved initials or a photo without changing the directory. */
  readonly draft?: Pick<ProfileFields, 'name' | 'photo'>;
  readonly decorative?: boolean | undefined;
  readonly name: string;
  readonly kind?: 'person' | 'person-large' | 'client' | undefined;
  /** The large person card's presence: on is an accent ring, away is dashed. */
  readonly presence?: 'on' | 'away' | undefined;
  /** In a stack, the person looking at this now. */
  readonly here?: boolean | undefined;
}

const TONES = { online: 'ok', away: 'warn', offline: 'idle' } as const;

export const initials = (name: string): string =>
  name
    .split(/\s+/u)
    .filter((part) => part !== '')
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .join('');

export function Avatar(props: AvatarProps): ReactElement {
  const { people, byActor } = useStaffProfiles();
  let profile;
  if (props.kind !== 'client') {
    if (props.personId) profile = people.get(props.personId);
    else if (props.actorId) profile = byActor?.get(props.actorId);
  }
  const identity = props.kind === 'client' ? undefined : (props.draft ?? profile);
  const name = identity?.name || props.name;
  const status = profile ? connectionLabel(profile) : null;
  const label = status === null ? name : `${name}, ${status}`;
  const classes = ['av', `av--${props.kind ?? 'person'}`];
  if (props.presence !== undefined) classes.push(`is-${props.presence}`);
  if (props.here === true) classes.push('is-here');
  return (
    <span
      className={classes.join(' ')}
      role="img"
      aria-hidden={props.decorative}
      aria-label={label}
      title={label}
      data-presence={profile?.presence}
    >
      {initials(name)}
      {identity?.photo ? (
        <img
          key={identity.photo}
          src={identity.photo}
          alt=""
          onError={(event) => {
            event.currentTarget.hidden = true;
          }}
        />
      ) : null}
      {profile?.presence === undefined ? null : <StatusLine node tone={TONES[profile.presence]} />}
    </span>
  );
}

export function AvatarStack(props: { readonly people: readonly AvatarProps[] }): ReactElement {
  return (
    <span className="avstack">
      {props.people.map((person) => (
        <Avatar key={person.personId ?? person.name} {...person} />
      ))}
    </span>
  );
}
