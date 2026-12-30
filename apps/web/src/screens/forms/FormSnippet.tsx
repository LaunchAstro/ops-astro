// SPDX-License-Identifier: AGPL-3.0-only
//
// The snippet a website pastes (#4206), shown once the form is published, with the contact of
// the version that is out. A clipboard that refuses, or none, is said as a failed copy; the text
// stands there to be copied by hand.

import { useState, type ReactElement } from 'react';
import { Button } from '@launchastro/ui';
import type { FormView } from '../../../../../packages/core-wire/src/index.ts';
import { snippetOf } from './snippet.ts';

async function copyText(text: string): Promise<boolean> {
  const clipboard = navigator.clipboard as Clipboard | undefined;
  if (clipboard === undefined) return false;
  try {
    await clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export function FormSnippet(props: {
  readonly form: FormView;
  readonly business: string;
}): ReactElement | null {
  const [said, setSaid] = useState('');
  const [version] = props.form.versions;
  if (version === undefined) return null;
  const { origin } = window.location;
  const text = snippetOf({
    origin,
    business: props.business,
    key: props.form.key,
    contact: version.content.contact,
  });
  const copy = async (): Promise<void> => {
    const copied = await copyText(text);
    setSaid(copied ? 'Copied.' : 'It could not be copied. Select it and copy by hand.');
  };
  return (
    <section aria-label="The snippet" data-forms="snippet">
      <h3 className="field__label">The snippet for your website</h3>
      <pre className="forms__snippet" tabIndex={0}>
        <code>{text}</code>
      </pre>
      <div className="forms__acts">
        <Button
          icon="link"
          onClick={() => {
            void copy();
          }}
        >
          Copy the snippet
        </Button>
        <span role="status">{said}</span>
      </div>
      <p className="forms__fact">
        If the website limits its scripts, it must allow {origin} for scripts and for connections.
      </p>
    </section>
  );
}
