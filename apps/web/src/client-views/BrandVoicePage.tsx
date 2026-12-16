// SPDX-License-Identifier: AGPL-3.0-only
import type { BrandVoiceProps } from '../screens/brand-voice/BrandVoice.tsx';
import { clientScreen } from './load.tsx';

export function BrandVoicePage(props: BrandVoiceProps) {
  return clientScreen((screens) => <screens.BrandVoiceScreen {...props} />);
}
