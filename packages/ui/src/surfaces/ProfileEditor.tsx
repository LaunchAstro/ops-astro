// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useRef, useState, type ReactElement } from 'react';
import { Button, TextField } from '../kit/controls.tsx';
import { Avatar } from '../kit/marks.tsx';
import { Dialog } from './ChatDialog.tsx';
import { thumbnail } from './profile-photo.ts';
import { Icon } from '../primitives/Icon.tsx';
import {
  useSaveAnswer,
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
  /** What an earlier, closed editor still has to say; the page behind this dialog is out of reach. */
  readonly notice: ReactElement | null;
  /** A save failed after the editor that sent it was closed. */
  readonly onLateFailure: () => void;
  readonly onClose: () => void;
}): ReactElement {
  const { save } = useStaffProfiles();
  return (
    <Dialog title="Profile" closeIconLabel="Close profile" focusFirstField onClose={props.onClose}>
      {props.notice}
      {props.profile && save ? (
        <ProfileForm
          key={props.profile.personId}
          profile={props.profile}
          email={props.email}
          save={save}
          onLateFailure={props.onLateFailure}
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

/** The editor's draft and its two slow steps: reading a chosen photo, and saving. */
function useProfileDraft(
  profile: StaffProfile,
  saveTo: (fields: ProfileFields) => Promise<boolean>,
  onAnswer: (saved: boolean) => void,
) {
  const { name, pronunciation, about, photo } = profile;
  // Only what the person changed: the rest follows the profile as it now is.
  const [changes, setChanges] = useState<Partial<ProfileFields>>({});
  const draft: ProfileFields = { name, pronunciation, about, photo, ...changes };
  const change = (fields: Partial<ProfileFields>): void => {
    setChanges((current) => ({ ...current, ...fields }));
  };
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const save = async (): Promise<void> => {
    if (busy || saving || !draft.name.trim()) return;
    setError('');
    setSaving(true);
    const saved = await saveTo({
      ...draft,
      name: draft.name.trim(),
      pronunciation: draft.pronunciation.trim(),
      about: draft.about.trim(),
    });
    onAnswer(saved);
    if (!saved) {
      setSaving(false);
      setError('Could not save your profile. Please try again.');
    }
  };
  const choosePhoto = async (file: File): Promise<void> => {
    if (!PHOTO_TYPES.includes(file.type) || file.size > 5 * 1024 * 1024) {
      setError('Choose a JPG, PNG or WebP up to 5 MB.');
      return;
    }
    setError('');
    setBusy(true);
    try {
      const image = await thumbnail(file);
      change({ photo: image });
    } catch {
      setError('Could not read this photo. Try a different image.');
    } finally {
      setBusy(false);
    }
  };
  return { draft, change, busy, saving, error, setError, save, choosePhoto };
}

const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

/** A hidden file input behind the Choose or Change photo button. */
function ChoosePhoto(props: { readonly form: ReturnType<typeof useProfileDraft> }): ReactElement {
  const { draft, busy, saving, choosePhoto } = props.form;
  const fileInput = useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        hidden
        ref={fileInput}
        type="file"
        accept={PHOTO_TYPES.join(',')}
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
    </>
  );
}

/** The photo preview with Choose or Change, and Remove once there is one. */
function PhotoField(props: {
  readonly profile: StaffProfile;
  readonly form: ReturnType<typeof useProfileDraft>;
}): ReactElement {
  const { draft, change, busy, saving, setError } = props.form;
  return (
    <div className="who-profile__photo">
      <Avatar
        kind="person-large"
        name={props.profile.name}
        personId={props.profile.personId}
        draft={{ name: draft.name.trim(), photo: draft.photo }}
        decorative
      />
      <div>
        <ChoosePhoto form={props.form} />
        {draft.photo === null ? null : (
          <Button
            variant="ghost"
            disabled={busy || saving}
            onClick={() => {
              setError('');
              change({ photo: null });
            }}
          >
            Remove
          </Button>
        )}
        <div className="field__hint">JPG, PNG or WebP up to 5 MB</div>
      </div>
    </div>
  );
}

/** What the person sees but does not edit here: their email, local time and time zone. */
function ProfileFacts({ email }: { readonly email: string }): ReactElement {
  return (
    <>
      <div className="who-profile__details field__hint">
        <span>
          <Icon name="envelope" size="sm" />
          {email}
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
    </>
  );
}

/** The three text fields, disabled while saving. */
function TextFields(props: { readonly form: ReturnType<typeof useProfileDraft> }): ReactElement {
  const { draft, change, saving } = props.form;
  return (
    <>
      <TextField
        label="Display name"
        disabled={saving}
        maxLength={80}
        required
        value={draft.name}
        onChange={(value) => change({ name: value })}
      />
      <TextField
        label="Name pronunciation"
        disabled={saving}
        maxLength={100}
        placeholder="How do you say your name?"
        value={draft.pronunciation}
        onChange={(value) => change({ pronunciation: value })}
      />
      <TextField
        label="About me (optional)"
        disabled={saving}
        maxLength={300}
        multiline
        value={draft.about}
        onChange={(value) => change({ about: value })}
      />
    </>
  );
}

function ProfileForm(props: {
  readonly email: string;
  readonly profile: StaffProfile;
  readonly save: (fields: ProfileFields) => Promise<boolean>;
  readonly onLateFailure: () => void;
  readonly onClose: () => void;
}): ReactElement {
  const onAnswer = useSaveAnswer(props.onClose, props.onLateFailure);
  const form = useProfileDraft(props.profile, props.save, onAnswer);
  return (
    <form
      className="stack"
      onSubmit={(event) => {
        event.preventDefault();
        void form.save();
      }}
    >
      <PhotoField profile={props.profile} form={form} />
      {form.error && (
        <div className="field__error" role="alert">
          {form.error}
        </div>
      )}
      <TextFields form={form} />
      <ProfileFacts email={props.email} />
      <footer className="form__actions">
        <Button variant="ghost" onClick={props.onClose}>
          Cancel
        </Button>
        <Button
          variant="primary"
          type="submit"
          busy={form.saving ? 'Saving…' : undefined}
          disabled={form.busy || !form.draft.name.trim()}
        >
          Save
        </Button>
      </footer>
    </form>
  );
}
