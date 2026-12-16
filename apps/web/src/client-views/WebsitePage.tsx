// SPDX-License-Identifier: AGPL-3.0-only
import type { WebsiteScreenProps } from '../screens/website-onboarding/WebsiteScreen.tsx';
import { clientScreen } from './load.tsx';

export function WebsitePage(props: WebsiteScreenProps) {
  return clientScreen((screens) => <screens.WebsiteScreen {...props} />);
}
