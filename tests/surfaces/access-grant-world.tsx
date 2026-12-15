// SPDX-License-Identifier: AGPL-3.0-only
//
// Steps on Settings ▸ Access's grant screen, taken the way a person takes
// them, for the cases drawn in `access-screen-world.tsx`'s world.

import { settle, type Mounted } from './mount.tsx';
import { openPerson } from './access-screen-world.tsx';

/** Open a team member's grant screen from the members list. */
export async function openGrant(view: Mounted, personId: string): Promise<void> {
  await openPerson(view, personId);
  await view.click('[data-access="person"] [data-act="give"] button');
}

/** Open an area of the grant grid, unless it is open. */
export async function openArea(view: Mounted, area: string): Promise<void> {
  if (view.find(`[data-area="${area}"] [data-permission]`) === null)
    await view.click(`[data-area="${area}"] [data-area-toggle] button`);
}

/** Tick one action alone in its permission's Details, opening its area and Details first. */
export async function tickLevel(view: Mounted, area: string, key: string): Promise<void> {
  await openArea(view, area);
  const [collection = ''] = key.split(':');
  if (view.find(`[data-level="${key}"]`) === null)
    await view.click(`[data-permission="${collection}"] [data-act="details"] button`);
  await view.click(`[data-level="${key}"] button[role="checkbox"]`);
}

/** Choose a level on one permission's row of the grid, opening its area first. */
export async function chooseLevel(
  view: Mounted,
  area: string,
  collection: string,
  level: 'view' | 'edit' | 'full',
): Promise<void> {
  await openArea(view, area);
  await view.click(`[data-level-pick="${collection} ${level}"] button[role="checkbox"]`);
}

/** Pick one client on the open grant screen, choosing Specific clients first. */
export async function pickClient(view: Mounted, clientId: string): Promise<void> {
  if (view.find('[data-client-pick]') === null) {
    await view.click('[data-scope-picker] .sel > button');
    await view.click('[data-scope-option="clients"]');
  }
  await view.click(`[data-client-pick="${clientId}"] button[role="checkbox"]`);
}

/** Review what the grant screen will give, confirm it, and let each answer arrive. */
export async function reviewAndGive(view: Mounted): Promise<void> {
  if (view.find('[data-confirm="grant"]') === null)
    await view.click('[data-access="grant"] [data-act="review"] button');
  await view.click('[data-confirm="grant"] [data-act="send"] button');
  for (let turn = 0; turn < 6; turn += 1) {
    // eslint-disable-next-line no-await-in-loop -- each grant is answered before the next is sent
    await settle();
  }
}
