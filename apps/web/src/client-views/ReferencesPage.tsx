// SPDX-License-Identifier: AGPL-3.0-only
import type { ReferencesScreenProps } from '../screens/brand-voice/references/Screen.tsx';
import { clientScreen } from './load.tsx';

export function ReferencesPage(props: ReferencesScreenProps) {
  return clientScreen((screens) => <screens.ReferencesScreen {...props} />);
}
