// SPDX-License-Identifier: AGPL-3.0-only
//
// A finished voice pack as one Markdown file (#4210): the portrait when there is one, then every
// part under its own title, ready for a writer or an assistant. The text is what the page draws: no
// settings of the writer's, and a link to another part is that part's title.

import type { VoicePackGetResult } from '../../../../../packages/core-wire/src/index.ts';
import { VOICE_PACK_PARTS } from '../../../../../packages/core-records/src/voice/rules.ts';
import { partText } from './pack-markdown.ts';

export const PACK_FILE_NAME = 'brand-voice.md';

export function packFile({ pack, portrait }: VoicePackGetResult): string {
  const parts = VOICE_PACK_PARTS.map(({ key, title }) => {
    const text = partText(pack?.parts[key] ?? '').trim();
    return `# ${title}\n\n${text === '' ? 'Nothing in this part yet.' : text}`;
  });
  return `${[...(portrait === null ? [] : [portrait.trim()]), ...parts].join('\n\n')}\n`;
}

/** The file handed to the browser to save; nothing is sent anywhere. */
export function savePackFile(answer: VoicePackGetResult): void {
  const url = URL.createObjectURL(new Blob([packFile(answer)], { type: 'text/markdown' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = PACK_FILE_NAME;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
