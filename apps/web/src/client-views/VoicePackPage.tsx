// SPDX-License-Identifier: AGPL-3.0-only
import type { VoicePackScreenProps } from '../screens/voice-pack/VoicePack.tsx';
import { clientScreen } from './load.tsx';

export function VoicePackPage(props: VoicePackScreenProps) {
  return clientScreen((screens) => <screens.VoicePackScreen {...props} />);
}
