// SPDX-License-Identifier: AGPL-3.0-only
//
// The look probes, one file per Stage 1 screen (UI-POLISH). Each probe names
// one element in the pinned mockup and the same element in the app, and the
// properties that must match; `look.ts --measure` pins the mockup's values in
// `<screen>.mockup.json` and `look.ts` holds the app to them. A screen's file
// is the one place its look is asserted, so two screens never share a list.

import { ACCESS } from './access.ts';
import { AGENT_PANE } from './agent-pane.ts';
import { BOARD } from './board.ts';
import { CONVERSATION } from './conversation.ts';
import { CLIENT_CONTACTS } from './client-contacts.ts';
import { CLIENT_BOARD } from './client-board.ts';
import { LEADS } from './leads.ts';
import { CLIENTS } from './clients.ts';
import { CLIENT_CARD } from './client-card.ts';
import { CONNECTIONS_COSTING } from './connections-costing.ts';
import { CONNECTIONS } from './connections.ts';
import { DOCK } from './dock.ts';
import { EXECUTIVE } from './executive.ts';
import { FRAME } from './frame.ts';
import { FRESHNESS } from './freshness.ts';
import { GALLERY_LOOK } from './gallery.ts';
import { INBOX } from './inbox.ts';
import { SETTINGS } from './settings.ts';
import { SHELL } from './shell.ts';
import { RAIL } from './rail.ts';
import { SIGN_IN } from './sign-in.ts';
import { STATES_SCREEN } from './states.ts';
import { TASK } from './task.ts';
import { TASK_PANEL } from './task-panel.ts';
import { TEAM } from './team.ts';
import { TELEMETRY } from './telemetry.ts';
import { TODOS } from './todos.ts';
import { WORKLOG } from './worklog.ts';
import type { LookScreen } from './probe.ts';

export { RULED_PAINT, type LookPrep, type LookProbe, type LookScreen } from './probe.ts';

export const LOOK_SCREENS: readonly LookScreen[] = [
  SHELL,
  RAIL,
  BOARD,
  TASK,
  SETTINGS,
  SIGN_IN,
  GALLERY_LOOK,
  STATES_SCREEN,
  ACCESS,
  TELEMETRY,
  CLIENTS,
  CLIENT_BOARD,
  CLIENT_CARD,
  CLIENT_CONTACTS,
  LEADS,
  DOCK,
  TODOS,
  TASK_PANEL,
  INBOX,
  TEAM,
  WORKLOG,
  FRAME,
  FRESHNESS,
  AGENT_PANE,
  CONVERSATION,
  CONNECTIONS,
  CONNECTIONS_COSTING,
  EXECUTIVE,
];

// Screens no longer held to the mockup, each with why. The app moved away from
// it on purpose, so a red there named no fault. Their probes stay in look/.
const CHANGED = "the app was changed on purpose, #3408; owner's word 25 December";
export const NOT_COMPARED: Readonly<Record<string, string>> = {
  shell: CHANGED,
  rail: CHANGED,
  board: CHANGED,
  'client-board': CHANGED,
  frame: CHANGED,
};

/**
 * The screens a check compares: the one asked for, or every screen still held to the mockup.
 * Measuring renews every screen's pinned values, those no longer compared too.
 */
export function screensToCompare(only?: string, measuring = false): readonly LookScreen[] {
  const screens = LOOK_SCREENS.filter((screen) =>
    only === undefined ? measuring || !Object.hasOwn(NOT_COMPARED, screen.id) : screen.id === only,
  );
  if (screens.length === 0) throw new Error(`look: no screen ${String(only)}`);
  return screens;
}

/** What a check says of the screens it leaves out: a line each, or none when one is asked for. */
export const leftOut = (only?: string): readonly string[] =>
  only === undefined
    ? Object.entries(NOT_COMPARED).map(([id, why]) => `not compared ${id}: ${why}`)
    : [];
