// SPDX-License-Identifier: AGPL-3.0-only
//
// `/legal/<business>/<document>/`: one of a business's published legal
// documents (C81, CS-16.20), read with no sign-in from the public read
// (`${PUBLIC_PREFIX}<business>/legal/<document>`) and never through the
// session's client, so no bearer goes with it. `/legal/<document>/` is the
// installation's own (#1999 D5), read from `${INSTALLATION_LEGAL_PREFIX}<document>`,
// which answers from the business that operates the installation and no other.
// Which of the two a page reads is said, never inferred from a missing name.
//
// An evidence link (`legalVersionPath`) pins a version and its digest in the
// query, and the page asks the public read for that version, not the latest.
// The API answers a missing business, an unpublished version, the breach
// runbook, a name that is no document and a pin naming no published words
// with one 404, and the page draws them as one "not published" state that
// says nothing about which it was.
// The body is drawn as text paragraphs, split on blank lines, never as markup.

import { useEffect, useState, type ReactElement } from 'react';
import { Card, Empty } from '@launchastro/ui';
import { pathTo } from '../routes.ts';
import {
  INSTALLATION_LEGAL_PREFIX,
  PUBLIC_PREFIX,
} from '../../../../packages/core-wire/src/index.ts';

/** The public documents, in the order sign-in lists them, and their titles. */
export const PUBLIC_DOCUMENTS = [
  ['privacy-policy', 'Privacy policy'],
  ['client-terms', 'Client terms'],
  ['data-handling', 'Data handling'],
] as const;

interface Published {
  readonly version: string;
  readonly body: string;
  readonly publishedAt: string;
}

type Answer = 'reading' | 'not-published' | 'failed' | Published;

/** Whose documents: a business's, by its key, or the installation's own. */
export type LegalSource = { readonly business: string } | 'installation';

export interface LegalScreenProps {
  readonly from: LegalSource;
  readonly document: string;
  /** The address's `?version=&digest=` pin, or nothing for the latest publication. */
  readonly query: string;
  readonly apiOrigin: string;
  /** Reads a public address: the open route's fetch, handed in by the registry. */
  readonly read: (address: string) => Promise<Response>;
}

/** The pin of an evidence link's query, as the public read takes it, or nothing. */
function pinOf(query: string): string {
  const asked = new URLSearchParams(query);
  const pin = new URLSearchParams();
  for (const name of ['version', 'digest']) {
    const value = asked.get(name);
    if (value !== null) pin.set(name, value);
  }
  return pin.size === 0 ? '' : `?${pin.toString()}`;
}

async function readPublished(props: LegalScreenProps): Promise<Answer> {
  const document = encodeURIComponent(props.document);
  const from =
    props.from === 'installation'
      ? INSTALLATION_LEGAL_PREFIX
      : `${PUBLIC_PREFIX}${encodeURIComponent(props.from.business)}/legal/`;
  const address = `${props.apiOrigin}${from}${document}${pinOf(props.query)}`;
  try {
    const response = await props.read(address);
    if (response.status === 404) return 'not-published';
    if (!response.ok) return 'failed';
    const body = (await response.json()) as Partial<Published>;
    const { version, publishedAt, body: words } = body;
    if (typeof version !== 'string' || typeof publishedAt !== 'string') return 'failed';
    return typeof words === 'string' ? { version, publishedAt, body: words } : 'failed';
  } catch {
    return 'failed';
  }
}

/** The legal page an open route draws: `from` its source, the address's own pin forwarded. */
export function legalPage(
  from: LegalSource,
  document: string,
  context: { readonly path: string; readonly apiOrigin: string; readonly fetch: typeof fetch },
): ReactElement {
  return (
    <LegalScreen
      key={context.path}
      from={from}
      document={document}
      query={new URL(context.path, 'http://here').search}
      apiOrigin={context.apiOrigin}
      read={context.fetch}
    />
  );
}

export function LegalScreen(props: LegalScreenProps): ReactElement {
  const [answer, setAnswer] = useState<Answer>('reading');
  const title = PUBLIC_DOCUMENTS.find(([name]) => name === props.document)?.[1];
  const { from, document, query, apiOrigin, read } = props;
  // One string for the effect's dependency: the source object is made anew on every draw.
  const source = from === 'installation' ? '' : from.business;
  useEffect(() => {
    let current = true;
    const whose: LegalSource = source === '' ? 'installation' : { business: source };
    void (async () => {
      const next = await readPublished({ from: whose, document, query, apiOrigin, read });
      if (current) setAnswer(next);
    })();
    return () => {
      current = false;
    };
  }, [source, document, query, apiOrigin, read]);

  return (
    <div data-screen="legal">
      {typeof answer === 'string' ? (
        <div className="readstate" data-outcome={answer}>
          <Empty title={STATES[answer]} />
        </div>
      ) : (
        <Card
          title={title ?? 'Legal document'}
          sub={`Version ${answer.version}, published ${answer.publishedAt.slice(0, 10)}`}
        >
          {paragraphsOf(answer.body).map((paragraph, index) => (
            <p key={index} data-paragraph="">
              {paragraph}
            </p>
          ))}
        </Card>
      )}
      <OtherDocuments from={from} document={document} />
    </div>
  );
}

const paragraphsOf = (body: string): readonly string[] =>
  body
    .split(/\n\s*\n/u)
    .map((paragraph) => paragraph.trim())
    .filter((paragraph) => paragraph !== '');

/** The same source's other public documents, and the way back to sign-in. */
function OtherDocuments(props: {
  readonly from: LegalSource;
  readonly document: string;
}): ReactElement {
  const { from } = props;
  const hrefOf = (document: string): string =>
    from === 'installation'
      ? pathTo('agency:installation-legal', { document })
      : pathTo('agency:legal', { business: from.business, document });
  return (
    <nav aria-label="Legal documents">
      {PUBLIC_DOCUMENTS.filter(([name]) => name !== props.document).map(([name, words]) => (
        <p key={name}>
          <a href={hrefOf(name)}>{words}</a>
        </p>
      ))}
      <p>
        <a href={pathTo('agency:sign-in')}>Back to sign in</a>
      </p>
    </nav>
  );
}

const STATES: Readonly<Record<Exclude<Answer, Published>, string>> = {
  reading: 'Reading the document…',
  'not-published': 'This document is not published.',
  failed: 'The document could not be read. Try again later.',
};
