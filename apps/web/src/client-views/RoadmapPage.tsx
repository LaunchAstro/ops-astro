// SPDX-License-Identifier: AGPL-3.0-only
import type { RoadmapResultsProps } from '../screens/brand-voice/RoadmapResults.tsx';
import { clientScreen } from './load.tsx';

export function RoadmapPage(props: RoadmapResultsProps) {
  return clientScreen((screens) => <screens.RoadmapResultsScreen {...props} />);
}
