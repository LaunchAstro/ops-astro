// SPDX-License-Identifier: AGPL-3.0-only
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import '../../packages/ui/src/index.ts';
import '../../apps/web/src/styles/6-slice.css';
import { ClientFrame } from '../../apps/web/src/client-frame.tsx';
import { matchRoute } from '../../apps/web/src/routes.ts';

function Fixture() {
  const [address, navigate] = useState('/portal/example-client/brand-voice/');
  const [signedOut, end] = useState(false);
  const title = matchRoute(address)?.route.title ?? '';
  return signedOut ? (
    <p data-signed-out>Signed out</p>
  ) : (
    <ClientFrame
      portal={{ client: { id: 'example-client', name: 'Harbour Physio' } }}
      address={address}
      title={title}
      navigate={navigate}
      onSignOut={() => end(true)}
      refused={false}
      page={
        <section className="page stack">
          <h2>{title}</h2>
          <p>Your answers and files are saved for your team.</p>
        </section>
      }
    />
  );
}
const host = document.querySelector('#app');
if (host !== null) createRoot(host).render(<Fixture />);
