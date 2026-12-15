// SPDX-License-Identifier: AGPL-3.0-only
//
// Settings ▸ Access's invitation (C39-T, CS-2.19): "Invite a team member"
// takes a name, an address and a role and sends `invitation.create`, the
// command the API and the command line reach under `access:share`. The form
// guards nothing the server checks, so every refusal stays reachable: a
// refused field is drawn under that field in the server's words, and what was
// typed stays. Once the invitation is made the form is cleared.
//
// It is drawn only for a person whose session holds `access:share`
// (`session.capabilities`); the server still refuses anyone else. An
// administrator's invitation also asks `access:manage` on the whole business,
// so the Administrator role is offered only to a session holding
// `access:manage`. The capabilities read names pairs, not scopes, so a holder
// at a narrower scope is still offered it and sees the server's refusal under
// Role.

import { useRef, useState, type FormEvent, type ReactElement } from 'react';
import { Button, Card, Select, TextField } from '@launchastro/ui';
import type { ReadState } from '../../data/authorised-read.ts';
import { isRefusal, type WireRefusal } from '../../operations/client.ts';
import type { SubmitResult } from '../../records/submit.ts';
import type {
  CapabilitiesResult,
  InvitationRole,
} from '../../../../../packages/core-wire/src/index.ts';

/** What `invitation.create` takes: its operands, `surface-operands.ts`. */
export interface Invitation {
  readonly name: string;
  readonly email: string;
  readonly role: InvitationRole;
}

/** The roles an invitation may name; an owner is never invited (`invitations.ts`). */
const ROLES: readonly { readonly value: InvitationRole; readonly label: string }[] = [
  { value: 'member', label: 'Team member' },
  { value: 'admin', label: 'Administrator' },
];

const BLANK: Invitation = { name: '', email: '', role: 'member' };

/** Keep admitted controls mounted through a background read; refusal or outage withdraws them. */
export const holdsAccess = (
  state: ReadState<CapabilitiesResult>,
  action: 'manage' | 'share',
): boolean => {
  const held =
    state.outcome === 'loading' ? state.previous : state.outcome === 'ready' ? state.value : null;
  return (
    held?.grants.some((grant) => grant.collection === 'access' && grant.action === action) ?? false
  );
};

/** The server's fixes, under the field its refusal names. */
const errorOf = (refusal: WireRefusal | null, field: keyof Invitation): string | undefined =>
  refusal?.names.includes(field) === true ? refusal.fixes.join(' ') || 'Refused.' : undefined;

/** Null when the page held the invitation back: nothing was sent. */
type OnInvite = (invitation: Invitation) => Promise<SubmitResult | null>;

/** The typed fields, the last refusal and whether this form's invitation is out. */
function useInvite(onInvite: OnInvite) {
  const own = useRef(false);
  const [fields, setFields] = useState<Invitation>(BLANK);
  const [refusal, setRefusal] = useState<WireRefusal | null>(null);
  const [sending, setSending] = useState(false);
  const set = (field: keyof Invitation) => (value: string) => {
    setFields((was) => ({ ...was, [field]: value }));
  };
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (own.current) return;
    own.current = true;
    setSending(true);
    const sent = fields;
    void (async () => {
      const result = await onInvite(sent);
      own.current = false;
      setSending(false);
      if (result === null) return;
      setRefusal(isRefusal(result) ? result : null);
      // Only the draft that was sent is cleared; anything typed since stays.
      if ('ok' in result) setFields((was) => (was === sent ? BLANK : was));
    })();
  };
  return { fields, refusal, sending, set, submit };
}

export function InviteMember(props: {
  readonly busy: boolean;
  /** The session holds `access:manage`, which an administrator's invitation asks. */
  readonly canInviteAdmin: boolean;
  readonly onInvite: OnInvite;
}): ReactElement {
  const { fields, refusal, sending, set, submit } = useInvite(props.onInvite);
  const text = (field: 'name' | 'email', label: string) => (
    <div data-field={field}>
      <TextField
        label={label}
        value={fields[field]}
        onChange={set(field)}
        error={errorOf(refusal, field)}
      />
    </div>
  );
  return (
    <div data-access="invite">
      <Card
        title="Invite a team member"
        sub="Makes a one-time link, pending until it is accepted, resent, revoked or expires. The list below says whether its email went out."
      >
        <form className="stack" onSubmit={submit}>
          {text('name', 'Name')}
          {text('email', 'Email')}
          <div data-field="role">
            <Select
              label="Role"
              value={fields.role}
              onChange={set('role')}
              options={props.canInviteAdmin ? ROLES : ROLES.filter((r) => r.value !== 'admin')}
              error={errorOf(refusal, 'role')}
            />
          </div>
          <div className="btnrow">
            <Button
              type="submit"
              variant="primary"
              busy={sending ? 'Inviting…' : undefined}
              disabled={props.busy}
            >
              Send invitation
            </Button>
          </div>
        </form>
      </Card>
    </div>
  );
}
