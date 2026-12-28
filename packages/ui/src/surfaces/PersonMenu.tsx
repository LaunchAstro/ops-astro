// SPDX-License-Identifier: AGPL-3.0-only
//
// The signed-in person menu (C23, CS-2.9, FA-SHELL-30, #3369): at the far
// right of the app strip, who is signed in drawn as their avatar (DS-PRIM-16),
// opening a menu (DS-PRIM-19) with their photo, name, presence, local time and
// email, then Profile (their own editor), Your settings and Sign out. The look
// is the kit's `Avatar`, `menu` and `menu__opt` rules and nothing of its own.

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactElement,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import { Banner } from '../kit/blocks.tsx';
import { Icon } from '../primitives/Icon.tsx';
import { Avatar, Divider } from '../kit/marks.tsx';
import { ProfileEditor, LocalTime } from './ProfileEditor.tsx';

import { connectionLabel, useStaffProfiles, type StaffProfile } from '../state/staff-profiles.tsx';

export interface PersonMenuProps {
  /** The person's own name, or null while it is unknown; the email stands in. */
  readonly name: string | null;
  /** The address they signed in with. */
  readonly email: string;
  /** Where their own preferences are: `/settings/` (You). */
  readonly settingsHref: string;
  readonly onSettings: () => void;
  readonly onSignOut: () => void;
}

/** Which panel is open, and its moves: one close for the menu's life. */
function usePanels(trigger: RefObject<HTMLButtonElement | null>) {
  const [panel, setPanel] = useState<'menu' | 'profile' | null>(null);
  // A parent's rerender must not rerun the menu's focus-on-open and move focus without a gesture.
  const onClose = useCallback(
    (refocus: boolean) => {
      setPanel(null);
      if (refocus) trigger.current?.focus();
    },
    [trigger],
  );
  const edit = (): void => {
    trigger.current?.focus();
    setPanel('profile');
  };
  const closeEditor = (): void => {
    onClose(false);
    requestAnimationFrame(() => trigger.current?.focus());
  };
  return { panel, setPanel, onClose, edit, closeEditor };
}

/** A save that failed after its editor closed, told until dismissed or an editor closes. */
function useLateFailure() {
  const [failed, setFailed] = useState(false);
  const clear = (): void => {
    setFailed(false);
  };
  const notice = failed ? (
    <Banner tone="bad" onDismiss={clear}>
      Could not save your earlier profile changes. Please try again.
    </Banner>
  ) : null;
  return {
    notice,
    clear,
    report: (): void => {
      setFailed(true);
    },
  };
}

export function PersonMenu(props: PersonMenuProps): ReactElement {
  const directory = useStaffProfiles();
  const profile = directory.you ? directory.people.get(directory.you) : undefined;
  const trigger = useRef<HTMLButtonElement | null>(null);
  const { panel, setPanel, onClose, edit, closeEditor } = usePanels(trigger);
  const late = useLateFailure();
  const open = panel === 'menu';
  const shown = profile?.name || props.name || props.email;
  return (
    <div className="who">
      <button
        ref={trigger}
        className="who__trigger"
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`${shown}, signed in`}
        title={shown}
        onClick={() => {
          if (!open) directory.refresh();
          setPanel(open ? null : 'menu');
        }}
      >
        <Avatar name={shown} personId={profile?.personId} decorative />
      </button>
      {open ? <MenuPanel {...props} {...{ shown, trigger, onClose, profile, edit }} /> : null}
      {panel === 'profile' ? (
        <ProfileEditor
          profile={profile}
          name={shown}
          email={props.email}
          notice={late.notice}
          onLateFailure={late.report}
          onClose={() => {
            late.clear();
            closeEditor();
          }}
        />
      ) : (
        late.notice &&
        // On the body: the strip stacks under the dock, which would cover it.
        createPortal(<div className="chat-toast">{late.notice}</div>, document.body)
      )}
    </div>
  );
}

/** The menu's head: the person's photo or initials, name, presence, local time and email. */
function MenuHead(props: {
  readonly shown: string;
  readonly email: string;
  readonly profile: StaffProfile | undefined;
}): ReactElement {
  const status = props.profile ? connectionLabel(props.profile) : null;
  return (
    <div className="who__head" role="presentation">
      <Avatar
        name={props.shown}
        personId={props.profile?.personId}
        kind="person-large"
        decorative
      />
      <div className="who__identity">
        <span className="who__name">{props.shown}</span>
        <span className="who__details field__hint">
          {status === null ? null : <span className="who__status">{status}</span>}
          <LocalTime />
        </span>
        {props.shown === props.email ? null : <span className="who__email">{props.email}</span>}
      </div>
    </div>
  );
}

/**
 * The open menu: focus on its first item, arrows between items, one Escape
 * back to the circle, Tab or a press outside closes it.
 */
function MenuPanel(
  props: PersonMenuProps & {
    readonly shown: string;
    readonly profile: StaffProfile | undefined;
    readonly edit: () => void;
    readonly trigger: RefObject<HTMLButtonElement | null>;
    readonly onClose: (refocus: boolean) => void;
  },
): ReactElement {
  const menu = useRef<HTMLDivElement | null>(null);
  const { onClose, trigger } = props;
  useFocusInClosedOutside(menu, trigger, onClose);
  return (
    <div
      ref={menu}
      className="menu who__menu"
      role="menu"
      aria-label="Signed in"
      onKeyDown={(event) => {
        onMenuKey(event, menu.current, onClose);
      }}
    >
      <MenuHead shown={props.shown} email={props.email} profile={props.profile} />
      <Divider />
      <button
        type="button"
        className="menu__opt"
        role="menuitem"
        aria-haspopup="dialog"
        onClick={props.edit}
      >
        <Icon name="user" />
        Profile
      </button>
      <a
        className="menu__opt"
        role="menuitem"
        href={props.settingsHref}
        onClick={(event) => {
          followSettings(event, onClose, props.onSettings);
        }}
      >
        <Icon name="settings-sliders" />
        Your settings
      </a>
      <Divider />
      <SignOut onClose={onClose} onSignOut={props.onSignOut} />
    </div>
  );
}

/** Sign out, closing the menu first; no focus is put back, as the page is leaving. */
function SignOut(props: {
  readonly onClose: (refocus: boolean) => void;
  readonly onSignOut: () => void;
}): ReactElement {
  return (
    <button
      className="menu__opt who__sign-out"
      role="menuitem"
      type="button"
      onClick={() => {
        props.onClose(false);
        props.onSignOut();
      }}
    >
      <Icon name="arrow-small-right" />
      Sign out
    </button>
  );
}

/**
 * A plain click on Your settings closes the menu and goes there in the app; a
 * click with another button or a modifier (a new tab or window) is the browser's.
 */
function followSettings(
  event: MouseEvent<HTMLAnchorElement>,
  onClose: (refocus: boolean) => void,
  onSettings: () => void,
): void {
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) {
    return;
  }
  event.preventDefault();
  onClose(false);
  onSettings();
}

/** Focus goes to the menu's first item on open; a press outside the menu and its circle closes it. */
function useFocusInClosedOutside(
  menu: RefObject<HTMLDivElement | null>,
  trigger: RefObject<HTMLButtonElement | null>,
  onClose: (refocus: boolean) => void,
): void {
  useEffect(() => {
    menu.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    const outside = (event: PointerEvent): void => {
      const target = event.target as Node | null;
      const inside = [menu.current, trigger.current].some(
        (each) => each?.contains(target) === true,
      );
      if (target !== null && !inside) onClose(false);
    };
    document.addEventListener('pointerdown', outside);
    return () => {
      document.removeEventListener('pointerdown', outside);
    };
  }, [menu, onClose, trigger]);
}

/** The menu's keys: arrows, Home and End between items, Escape back to the circle, Tab away. */
function onMenuKey(
  event: KeyboardEvent<HTMLDivElement>,
  menu: HTMLDivElement | null,
  onClose: (refocus: boolean) => void,
): void {
  const items = [...(menu?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
  const at = items.indexOf(document.activeElement as HTMLElement);
  const move = (to: number): void => {
    event.preventDefault();
    items[(to + items.length) % items.length]?.focus();
  };
  if (event.key === 'Escape') {
    // One Escape, this menu's: it does not also close a drawer behind it.
    event.preventDefault();
    event.stopPropagation();
    onClose(true);
  } else if (event.key === 'ArrowDown') move(at + 1);
  else if (event.key === 'ArrowUp') move(at - 1);
  else if (event.key === 'Home') move(0);
  else if (event.key === 'End') move(items.length - 1);
  else if (event.key === 'Tab') onClose(false);
}
