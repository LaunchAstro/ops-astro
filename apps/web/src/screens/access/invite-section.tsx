// SPDX-License-Identifier: AGPL-3.0-only
//
// Settings ▸ Access's invitation section (C39-T): the form that sends
// `invitation.create` under `access:share`, and the business's invitations
// from `invitation.list`, each pending one with `invitation.resend` and
// `invitation.revoke`. It has its own outcome line and holds one act at a time.

import type { ReactElement } from 'react';
import type { OperationsClient } from '../../operations/client.ts';
import type { SubmitResult } from '../../records/submit.ts';
import { InviteMember, type Invitation } from './invite.tsx';
import { Invitations, type InvitationAct } from './invitations.tsx';
import type { Act } from './use-act.tsx';

const inviteWith =
  (client: OperationsClient, act: Act) =>
  async (invitation: Invitation): Promise<SubmitResult | null> =>
    await act(
      () => client.mutate('invitation.create', { ...invitation }),
      `Invitation made for ${invitation.name}. The list below says whether its email went out.`,
    );

const actOnInvitationWith =
  (client: OperationsClient, act: Act): InvitationAct =>
  (command, invitation) => {
    const done = command === 'invitation.resend' ? 'Sent again' : 'Revoked';
    void act(
      () => client.mutate(command, { invitationId: invitation.invitationId }),
      `${done}: the invitation to ${invitation.name}.`,
    );
  };

/** C39-T: the invitation form and the business's invitations, for a holder of `access:share`. */
export function InviteSection(props: {
  readonly client: OperationsClient;
  readonly busy: boolean;
  readonly act: Act;
  readonly canManage: boolean;
  readonly grantKey: string;
  readonly version: number;
  readonly outcome: ReactElement | null;
}): ReactElement {
  const { client, act } = props;
  return (
    <section className="sec" data-access-section="invitations">
      {props.outcome}
      <InviteMember
        busy={props.busy}
        canInviteAdmin={props.canManage}
        onInvite={inviteWith(client, act)}
      />
      <Invitations
        client={client}
        grantKey={props.grantKey}
        version={props.version}
        onAct={actOnInvitationWith(client, act)}
        canManage={props.canManage}
        busy={props.busy}
      />
    </section>
  );
}
