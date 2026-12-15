// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useRef, useState, type ReactElement } from 'react';
import { Button, TextField } from '../kit/controls.tsx';
import { Avatar } from '../kit/marks.tsx';
import { Dialog } from './ChatDialog.tsx';
import { thumbnail } from './profile-photo.ts';
import { Icon } from '../primitives/Icon.tsx';
import {
  useStaffProfiles,
  type ProfileFields,
  type StaffProfile,
} from '../state/staff-profiles.tsx';

export function LocalTime({ timeZone }: { readonly timeZone?: string | null } = {}): ReactElement {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setTimeout(
      () => {
        setNow(new Date());
      },
      60_000 - (now.getTime() % 60_000),
    );
    return () => {
      clearTimeout(timer);
    };
  }, [now]);
  let formatted: string;
  try {
    formatted = now.toLocaleTimeString('en-AU', {
      hour: 'numeric',
      minute: '2-digit',
      timeZone: timeZone ?? undefined,
    });
  } catch {
    return <span>Time zone unavailable</span>;
  }
  return (
    <span className="who__time">
      <Icon name="clock" size="sm" />
      {formatted} local time
    </span>
  );
}

export function ProfileEditor(props: {
  readonly name: string;
  readonly email: string;
  readonly profile: StaffProfile | undefined;
  readonly onClose: () => void;
}): ReactElement {
  const { save } = useStaffProfiles();
  return (
    <Dialog title="Profile" closeIconLabel="Close profile" focusFirstField onClose={props.onClose}>
      {props.profile && save ? (
        <ProfileForm
          key={props.profile.personId}
          profile={props.profile}
          email={props.email}
          save={save}
          onClose={props.onClose}
        />
      ) : (
        <>
          <div className="who-profile__photo">
            <Avatar name={props.name} kind="person-large" decorative />
            <div>
              {props.name}
              <div className="field__hint">{props.email}</div>
              <LocalTime />
            </div>
          </div>
          <div className="field__hint">Profile editing is unavailable here.</div>
        </>
      )}
    </Dialog>
  );
}

function ProfileForm(props: {
  readonly email: string;
  readonly profile: StaffProfile;
  readonly save: (fields: ProfileFields) => Promise<boolean>;
  readonly onClose: () => void;
}): ReactElement {
  const { name, pronunciation, about, photo } = props.profile;
  const [draft, setDraft] = useState({ name, pronunciation, about, photo });
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const fileInput = useRef<HTMLInputElement>(null);
  const save = async () => {
    if (busy || saving || !draft.name.trim()) return;
    setError('');
    setSaving(true);
    const saved = await props.save({
      ...draft,
      name: draft.name.trim(),
      pronunciation: draft.pronunciation.trim(),
      about: draft.about.trim(),
    });
    if (saved) props.onClose();
    else {
      setSaving(false);
      setError('Could not save your profile. Please try again.');
    }
  };
  const choosePhoto = async (file: File) => {
    if (
      !['image/jpeg', 'image/png', 'image/webp'].includes(file.type) ||
      file.size > 5 * 1024 * 1024
    ) {
      setError('Choose a JPG, PNG or WebP up to 5 MB.');
      return;
    }
    setError('');
    setBusy(true);
    try {
      const image = await thumbnail(file);
      setDraft((current) => ({ ...current, photo: image }));
    } catch {
      setError('Could not read this photo. Try a different image.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      className="stack"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <div className="who-profile__photo">
        <Avatar
          kind="person-large"
          name={props.profile.name}
          personId={props.profile.personId}
          draft={{ name: draft.name.trim(), photo: draft.photo }}
          decorative
        />
        <div>
          <input
            hidden
            ref={fileInput}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = '';
              if (file) void choosePhoto(file);
            }}
          />
          <Button
            disabled={saving}
            icon="picture"
            busy={busy ? 'Loading…' : undefined}
            onClick={() => {
              fileInput.current?.click();
            }}
          >
            {draft.photo === null ? 'Choose photo' : 'Change photo'}
          </Button>
          {draft.photo === null ? null : (
            <Button
              variant="ghost"
              disabled={busy || saving}
              onClick={() => {
                setError('');
                setDraft({ ...draft, photo: null });
              }}
            >
              Remove
            </Button>
          )}
          <div className="field__hint">JPG, PNG or WebP up to 5 MB</div>
        </div>
      </div>
      {error && (
        <div className="field__error" role="alert">
          {error}
        </div>
      )}
      <TextField
        label="Display name"
        disabled={saving}
        maxLength={80}
        required
        value={draft.name}
        onChange={(value) => setDraft({ ...draft, name: value })}
      />
      <TextField
        label="Name pronunciation"
        disabled={saving}
        maxLength={100}
        placeholder="How do you say your name?"
        value={draft.pronunciation}
        onChange={(value) => setDraft({ ...draft, pronunciation: value })}
      />
      <TextField
        label="About me (optional)"
        disabled={saving}
        maxLength={300}
        multiline
        value={draft.about}
        onChange={(value) => setDraft({ ...draft, about: value })}
      />
      <div className="who-profile__details field__hint">
        <span>
          <Icon name="envelope" size="sm" />
          {props.email}
        </span>
        <LocalTime />
        <span>
          <Icon name="globe" size="sm" />
          {Intl.DateTimeFormat().resolvedOptions().timeZone}
        </span>
      </div>
      <div className="field__hint">
        Your team can see your profile and local time. Only you see your email here.
      </div>
      <footer className="form__actions">
        <Button variant="ghost" onClick={props.onClose}>
          Cancel
        </Button>
        <Button
          variant="primary"
          type="submit"
          busy={saving ? 'Saving…' : undefined}
          disabled={busy || !draft.name.trim()}
        >
          Save
        </Button>
      </footer>
    </form>
  );
}
