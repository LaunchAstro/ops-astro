// SPDX-License-Identifier: AGPL-3.0-only
//
// What a page drawn with no shell carries: the brand mark over it, and the
// installation's legal documents and the version stamp under it. Sign-in
// draws both itself. The pages a person reaches before they can sign in
// (an invitation, a first password, a forgotten one) stand in
// `SignedOutFrame`, so none of the team's menu, search or timer is around them.

import type { ReactElement, ReactNode } from 'react';
import { BrandMark } from '@launchastro/ui';
import { buildStamp } from '../app-state.ts';
import { pathTo } from '../routes.ts';
import { PUBLIC_DOCUMENTS } from './Legal.tsx';

export const SignedOutBrand = (): ReactElement => (
  <div className="signin__brand">
    <BrandMark variant="wordmark" />
    <span className="rail__hub">Ops Astro</span>
  </div>
);

export function SignedOutFoot(props: {
  /** The version stamp; the build's own when not given. */
  readonly build?: string | null | undefined;
}): ReactElement {
  const build = props.build === undefined ? buildStamp() : props.build;
  return (
    <>
      {/* The installation's own legal documents (C81, #1999 D5), at addresses that name no business. */}
      <nav aria-label="Legal documents">
        {PUBLIC_DOCUMENTS.map(([document, words]) => (
          <p key={document}>
            <a href={pathTo('agency:installation-legal', { document })}>{words}</a>
          </p>
        ))}
      </nav>
      {/* The version stamp's fixed place when there is no rail (S0-1). */}
      <p className="rail__build signin__build" data-build={build ?? ''}>
        {build === null ? 'Build not stamped' : `Build ${build}`}
      </p>
    </>
  );
}

/** The page's card shows its title; the heading names the page to a screen reader. */
export const SignedOutFrame = (props: {
  readonly title: string;
  readonly children: ReactNode;
}): ReactElement => (
  <main className="signin" data-alone>
    <h1 className="visually-hidden">{props.title}</h1>
    <SignedOutBrand />
    <div className="signin__form">{props.children}</div>
    <SignedOutFoot />
  </main>
);
