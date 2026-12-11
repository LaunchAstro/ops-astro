// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom

import { expect, it } from 'vitest';
import { BrandVoiceSection } from '../../apps/web/src/screens/clients/brand-voice-section.tsx';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { mount, settle } from '../surfaces/mount.tsx';
import { json } from './mp-2-1-support.tsx';

it('staff can see permission history when questionnaire answers are withheld', async () => {
  const clientId = '7a3c1f0e-0000-4000-8000-0000000002c1';
  const client = new OperationsClient({
    origin: 'http://api.test',
    businessKey: 'alpha',
    signedIn: true,
    fetch: (url) =>
      Promise.resolve(
        String(url).endsWith('/client/ai_permission')
          ? json({
              ok: true,
              permission: {
                clientId,
                modelEgress: false,
                providers: [],
                handlesHealth: false,
                noAgentEdits: false,
                archived: false,
                canChange: false,
                requests: [
                  {
                    id: 'receipt',
                    enabled: false,
                    outcome: 'applied',
                    requestedOn: '2026-12-10',
                    recordedAt: '2026-12-10T08:00:00Z',
                    requestedByName: 'Casey Contact',
                  },
                ],
              },
            })
          : json({ refused: true, code: 'NOT_FOUND', names: [], fixes: [] }, 404),
      ),
  });
  const page = await mount(
    <BrandVoiceSection client={client} clientId={clientId} grantKey="alpha:staff" />,
  );
  try {
    await settle();
    expect(page.find('[data-ai-permission]')).not.toBeNull();
    expect(page.text()).toContain('AI use is off.');
    expect(page.text()).toContain('Casey Contact');
    expect(page.find('[data-brand-voice]')).toBeNull();
    expect(page.find('[role="switch"]')).toBeNull();
  } finally {
    await page.unmount();
  }
});
