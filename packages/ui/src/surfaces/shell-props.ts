// SPDX-License-Identifier: AGPL-3.0-only
import type { MouseEvent, ReactNode } from 'react';
import type { DockProps } from './Dock.tsx';
import type { RailEntry } from './RailParts.tsx';
import type { Freshness } from '../kit/treatments.tsx';
import type { TabEntry } from './TabRow.tsx';

export interface ShellProps {
  readonly face: 'agency' | 'client';
  readonly rail: readonly RailEntry[];
  readonly railExtra?: ReactNode;
  /** The address of the page being drawn, so the rail can mark it. */
  readonly here: string;
  readonly title: string;
  readonly meta?: ReactNode;
  /** The dock, or null where there is none: signed out, and on the client face (R17). */
  readonly dock: DockProps | null;
  /** The dock's grid track: the seated group's width, or 0 while it floats. */
  readonly dockWidth?: number;
  /** The one sheet height below the side tier, so the page can be padded under it. */
  readonly dockSheetHeight?: number;
  /** The person's rail: folded to the 56px strip, and its width while open. */
  readonly railCollapsed?: boolean;
  readonly railWidth?: number;
  /** Whose rail it is (business and person): a change ends a drag in progress. */
  readonly railOwner?: string;
  readonly onRailFold?: () => void;
  /** The rail's width while its grip moves. */
  readonly onRailResize?: (width: number) => void;
  /** The width the grip was let go at, to keep. */
  readonly onRailResizeEnd?: (width: number) => void;
  /** Every click inside the shell, heard after its target's own handlers. */
  readonly onClick?: (event: MouseEvent<HTMLDivElement>) => void;
  /** The app strip (MP-2-5), placed first in the chrome. */
  readonly strip?: ReactNode;
  /** The current section's tab row, or null where the section has one page. */
  readonly tabs?: {
    readonly id: string;
    readonly label: string;
    readonly entries: readonly TabEntry[];
  } | null;
  /** The header's freshness marker (CS-1.1), or null to draw none. */
  readonly freshness?: Freshness | null;
  /** The narrow drawer (MP-2-8): open or not is the application's state. */
  readonly nav?: { readonly open: boolean; readonly onToggle: (open: boolean) => void };
  /**
   * An in-app address a plain click on a link inside the shell asked for. The
   * link is left to the browser for a modified click, another target or
   * another origin.
   */
  readonly onNavigate?: (href: string) => void;
  /**
   * The build identifier, drawn at the foot of the rail (S0-1, line C2). Null
   * is a build that carries none, and the rail says so rather than going blank.
   */
  readonly build: string | null;
  readonly children: ReactNode;
}
