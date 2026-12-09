// SPDX-License-Identifier: AGPL-3.0-only
//
// `/settings/access/`: Settings ▸ Access (C32), and C58's act on it.
//
// The members list and each person's or agent's page come from one read,
// `access.read`, which is one list of people underneath team members, client
// logins and agents (RC-22): this screen keeps no people list of its own. A
// row opens that person's page (`access/members.tsx`, `access/person.tsx`):
// their grants as policy rows and what the grant check would allow them now,
// in plain words, over the whole business, one client or one record. A client
// is named only from the read's own client records; a scope the read does not
// list is said as that, never by its identifier. Which page is open belongs to
// one business: a business switch, or a reread that no longer lists the
// person, shows the members list.
//
// C60's client privacy card is a fifth write, `client.set_privacy`, under
// `privacy:manage`; its refusals are drawn like the others.
//
// Four writes, each the command the server checks under `access:manage`:
// `access.grant` gives one person one key over the business or one client,
// or the staff preset's keys in one act (`access.grant_preset`, #2559);
// `access.revoke` ends one grant, by the id the read lists, from its policy's
// Remove list once confirmed; `access.end`, on a team member's page, ends a
// person's access in one act (their login, every session and their grants),
// sent only once it is confirmed; `delegation.revoke` ends
// an agent's, by its delegation, also once confirmed. After each, the list is
// read again: the preview on the page is always the server's, never this
// screen's guess. A refusal is shown in the server's words and changes nothing
// on the page. The last of these writes whose answer was lost goes again under
// its operation id only when the same act is pressed again, so the server
// replays what it stored; any other act, or a known answer, ends it.
//
// C39-T's: "Invite a team member" sends `invitation.create` under
// `access:share`, drawn only when `session.capabilities` says the session
// holds that key (`access/invite.tsx`); the server still refuses anyone else.
// Under it, the business's invitations from `invitation.list`, each pending
// one with `invitation.resend` and `invitation.revoke` (`access/invitations.tsx`).
// It sits beside the access list, not inside it: `access.read` asks
// `access:manage`, and a holder of `access:share` alone still invites. An
// administrator's invitation, made or resent, also asks `access:manage`:
// without it the role is not offered and such a resend is not drawn.
// Each section has its own outcome line and holds one act at a time.
//
// API-2's agent credential (U18) is its own section, drawn only when
// `session.capabilities` says the session holds `credential:write`
// (`access/credential.tsx`). A business or person switch answers that read
// loading, so the section goes and its secret and what it made go with it.

import { useState, type ReactElement } from 'react';
import { useRead } from '../data/use-read.ts';
import type { OperationsClient } from '../operations/client.ts';
import type { SubmitResult } from '../records/submit.ts';
import { RecordState } from '../views/record-state.tsx';
import type {
  AccessReadResult,
  CapabilitiesResult,
  PersonView,
} from '../../../../packages/core-wire/src/index.ts';
import { GiveAccess, GiveStaffAccess, giveStaffWith } from './access/acts.tsx';
import { AgentCredential, holdsCredentialWrite } from './access/credential.tsx';
import { holdsAccess, InviteMember, type Invitation } from './access/invite.tsx';
import { Invitations, type InvitationAct } from './access/invitations.tsx';
import { ClientPrivacy } from './access/privacy.tsx';
import { Members, type Open } from './access/members.tsx';
import { AgentPage, PersonPage } from './access/person.tsx';
import { keyWords } from './access/words.ts';
import { usePending } from './access/pending.tsx';
import { useAct, useHeldSend, type Act, type Send } from './access/use-act.tsx';

export interface AccessScreenProps {
  readonly client: OperationsClient;
  readonly grantKey: string;
}

const giveWith =
  (send: Send, act: Act) =>
  (holder: PersonView, key: string, clientId: string | null): void => {
    const [collection, action] = key.split(':');
    const body = { holderId: holder.personId, collection, action, clientId };
    const words = keyWords(collection ?? '', action ?? '');
    void act(() => send('access.grant', body), `Gave ${holder.name} ${words}.`);
  };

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

/** Which view the lists show: the members list, or one person's or agent's page, in one business. */
interface Showing {
  readonly business: string;
  readonly kind: 'members' | 'person' | 'agent';
  readonly id: string;
}

/** The open person or agent page, while this read still lists them; else null. */
function openPage(props: {
  readonly showing: Showing;
  readonly result: AccessReadResult;
  readonly onBack: () => void;
  readonly pending: ReturnType<typeof usePending>;
}): ReactElement | null {
  const { showing, result, pending } = props;
  if (showing.kind === 'agent') {
    const agent = result.agents.find((each) => each.delegationId === showing.id);
    return agent === undefined ? null : (
      <AgentPage
        agent={agent}
        clients={result.clientRecords}
        onBack={props.onBack}
        onRevoke={pending.onRevokeDelegation}
      />
    );
  }
  const member = result.team.find((each) => each.personId === showing.id);
  const person = member ?? result.clients.find((each) => each.personId === showing.id);
  return showing.kind !== 'person' || person === undefined ? null : (
    <PersonPage
      person={person}
      team={member !== undefined}
      result={result}
      onBack={props.onBack}
      onRevokeGrant={pending.onRevokeGrant}
      onEnd={pending.onEnd}
    />
  );
}

function AccessLists(props: {
  readonly client: OperationsClient;
  readonly result: AccessReadResult;
  readonly busy: boolean;
  readonly act: Act;
  readonly outcome: ReactElement | null;
}): ReactElement {
  const { client, result, act } = props;
  const send = useHeldSend(client);
  const pending = usePending(send, act);
  const business = client.businessKey;
  const [showing, setShowing] = useState<Showing>({ business, kind: 'members', id: '' });
  const onOpen: Open = (to) => setShowing({ business, ...to });
  const onBack = (): void => setShowing({ business, kind: 'members', id: '' });
  // A page from another business, or of someone a reread no longer lists, is the members list.
  const page =
    showing.business === business ? openPage({ showing, result, onBack, pending }) : null;
  return (
    <>
      <section className="sec">
        <h2 className="sec__head">Who may do what</h2>
        <p className="card__sub">In {client.businessKey}, as the server grants it now.</p>
        {props.outcome}
        <div className="stack" data-access-lists>
          {pending.confirmations(result)}
          {page ?? <Members result={result} onOpen={onOpen} />}
        </div>
      </section>
      {page === null ? (
        <>
          <section className="sec">
            <GiveStaffAccess result={result} busy={props.busy} onGive={giveStaffWith(send, act)} />
            <GiveAccess result={result} busy={props.busy} onGive={giveWith(send, act)} />
          </section>
          <section className="sec">
            <ClientPrivacy
              result={result}
              busy={props.busy}
              onSet={(body, name) =>
                act(() => send('client.set_privacy', body), `Saved ${name}'s privacy settings.`)
              }
            />
          </section>
        </>
      ) : null}
    </>
  );
}

/** C39-T: the invitation form and the business's invitations, for a holder of `access:share`. */
function InviteSection(props: {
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

export function AccessScreen(props: AccessScreenProps): ReactElement {
  const { client, grantKey } = props;
  const { state, reload } = useRead<AccessReadResult>({
    grantKey,
    run: () => client.read<AccessReadResult>('access.read', {}),
    deps: [client],
  });
  const capabilities = useRead<CapabilitiesResult>({
    grantKey,
    run: () => client.read<CapabilitiesResult>('session.capabilities', {}),
    deps: [client],
  });
  const lists = useAct(reload);
  const invites = useAct(reload);
  // The top bar names the page; the body is the page kit's sections (PAGE-MAP SH-40 to 44).
  return (
    <div className="secs" data-screen="access" data-business={client.businessKey}>
      <p className="card__sub" data-page-lead>
        Who may do what in {client.businessKey}, as the server grants it now.
      </p>
      <RecordState state={state} subject="access list" onRetry={reload} keep>
        {(result) => (
          <div className="secs">
            <AccessLists
              client={client}
              result={result}
              busy={lists.busy}
              act={lists.act}
              outcome={lists.outcome}
            />
          </div>
        )}
      </RecordState>
      {holdsCredentialWrite(capabilities.state) ? <AgentCredential client={client} /> : null}
      {holdsAccess(capabilities.state, 'share') ? (
        <InviteSection
          client={client}
          busy={invites.busy}
          act={invites.act}
          canManage={holdsAccess(capabilities.state, 'manage')}
          grantKey={grantKey}
          version={invites.version}
          outcome={invites.outcome}
        />
      ) : null}
    </div>
  );
}
