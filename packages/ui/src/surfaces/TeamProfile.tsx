// SPDX-License-Identifier: AGPL-3.0-only
import { useState, type ReactElement } from 'react';
import { Button } from '../kit/controls.tsx';
import { Avatar } from '../kit/marks.tsx';
import { connectionLabel, type StaffProfile } from '../state/staff-profiles.tsx';
import { Dialog } from './ChatDialog.tsx';
import { LocalTime } from './ProfileEditor.tsx';

export function TeamProfile({ profile }: { readonly profile: StaffProfile }): ReactElement {
  const [open, setOpen] = useState(false);
  const close = (): void => setOpen(false);
  const status = connectionLabel(profile);
  return (
    <>
      <Button
        variant="text"
        aria-label={`View profile for ${profile.name}`}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        View profile
      </Button>
      {open ? (
        <Dialog title="Profile" closeIconLabel="Close profile" onClose={close}>
          <div className="who-profile__photo">
            <Avatar
              kind="person-large"
              name={profile.name}
              personId={profile.personId}
              decorative
            />
            <div>
              <h3 className="card__title">{profile.name}</h3>
              {profile.pronunciation ? (
                <div className="setrow__note">{profile.pronunciation}</div>
              ) : null}
              <div className="who__details field__hint">
                {status === null ? null : <span>{status}</span>}
                {profile.timeZone ? <LocalTime timeZone={profile.timeZone} /> : null}
              </div>
            </div>
          </div>
          {profile.about ? (
            <div className="field">
              <h4 className="setrow__k">About me</h4>
              <div className="tmc__about">{profile.about}</div>
            </div>
          ) : null}
        </Dialog>
      ) : null}
    </>
  );
}
