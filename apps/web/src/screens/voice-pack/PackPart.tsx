// SPDX-License-Identifier: AGPL-3.0-only
//
// One guidance part of a voice pack, read: its text through the kit's Markdown reader, as a
// client may follow links, and each of its tables through the kit's table. Nothing in a part is
// ever drawn as HTML.

import type { ReactElement } from 'react';
import { Empty, RichTextView, Table } from '@launchastro/ui';
import { packBlocks } from './pack-markdown.ts';

export function PackPart(props: { readonly title: string; readonly source: string }): ReactElement {
  const blocks = packBlocks(props.source);
  if (blocks.length === 0) return <Empty look="inline" title="Nothing in this part yet." />;
  return (
    <div className="stack" data-voice-part-text="">
      {blocks.map((block, place) =>
        block.kind === 'text' ? (
          <RichTextView key={place} source={block.source} audience="client" />
        ) : (
          <Table
            key={place}
            caption={`${props.title}, table`}
            columns={block.header.map((label, column) => ({ key: String(column), label }))}
            rows={block.rows.map((row) =>
              Object.fromEntries(
                row.map((cell, column) => [
                  String(column),
                  <RichTextView key={column} source={cell} audience="client" />,
                ]),
              ),
            )}
          />
        ),
      )}
    </div>
  );
}
