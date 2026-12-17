// SPDX-License-Identifier: AGPL-3.0-only
//
// One row of the Projects board (MP-5-8): what its nine cells draw, as the
// screen maps it from the board's read. Values the product does not store
// yet are null or zero, never invented.

export type Estimate =
  | { readonly kind: 'time'; readonly minutes: number }
  | { readonly kind: 'tokens'; readonly tokens: number; readonly by: string };

export type Actual =
  | { readonly kind: 'time'; readonly minutes: number }
  | { readonly kind: 'tokens'; readonly tokens: number; readonly runs: number };

/** A parent's totals: its own minutes and every subtask's below it (`project-rollup.ts`). */
export interface Rollup {
  /** Null when neither the task nor any subtask has a time estimate. */
  readonly estimate: Estimate | null;
  /** Null when no time is logged on the task or any subtask. */
  readonly actual: Actual | null;
  /** How many subtasks, at every level, the totals include. */
  readonly subtasks: number;
}

export interface ProjectRow {
  readonly id: string;
  readonly key: string;
  readonly name: string;
  readonly rank: { readonly number: number | null; readonly calc: string };
  readonly starred: boolean;
  readonly client: string | null;
  readonly assignee: {
    readonly id: string;
    readonly name: string;
    readonly agent: boolean;
  } | null;
  readonly due: string | null;
  readonly completed: boolean;
  readonly stage: string | null;
  readonly status: string;
  /** Where the status stands in the workflow, from its state record; null when unknown. */
  readonly statusPosition: number | null;
  /** Why the task waits, drawn after its group's heading; null for none. */
  readonly waitReason: string | null;
  /** The task's category, a chip on the board (MP-5-12); null for none. */
  readonly category: string | null;
  /** True when the task waits at an open gate for the viewer's decision (MP-5-12). */
  readonly awaitingDecision: boolean;
  readonly estimate: Estimate | null;
  readonly actual: Actual | null;
  /**
   * The totals the Estimates and Actual cells draw on a row with subtasks;
   * absent, the row draws its own `estimate` and `actual`. The estimate
   * editor always edits the task's own estimate.
   */
  readonly rollup?: Rollup;
  /**
   * The in-product address the hover door goes to, the task's page link
   * (MP-4-12), already checked as one; absent, the door is the task's own page.
   */
  readonly page?: string;
  /** The revision the row was read at; an edit opened on it is sent against it. Absent, none. */
  readonly revision?: number;
  readonly comments: {
    readonly client: number;
    readonly mentions: number;
    readonly latest: string | null;
  };
  /** The reader's own agents that may take this task (Assign to AI); never anyone else's. */
  readonly agents?: readonly AgentOption[];
  /** True when the reader's agent holds the task and its tick sends it to Needs review (P-30). */
  readonly toReview?: boolean;
  /** The row this task is a subtask of: it is drawn under that row, not as its own. */
  readonly parent?: string;
  /** True on a parent drawn only so a subtask a filter matched has somewhere to sit. */
  readonly context?: true;
}

/**
 * What a Projects row can do, as the page hands it in (MP-5-9): the page owns
 * the commands, the row only draws the controls. A control whose callback is
 * absent is not drawn.
 */
export interface RowActions {
  /** The tick: `true` completes, `false` reopens, through the one completion transition. */
  readonly onTick?: (row: ProjectRow, done: boolean) => void;
  /** A rename in place, already trimmed, changed and not blank. */
  readonly onRename?: (row: ProjectRow, title: string) => void | boolean;
  /** Open the task beside the board (a plain click, after the double-click window). */
  readonly onOpen?: (row: ProjectRow, beside?: boolean, origin?: 'row') => void;
  readonly onAddSubtask?: (row: ProjectRow, beside?: boolean) => void;
  /** Open the task beside the board on its conversation: the comment badge's door (P-36). */
  readonly onOpenComments?: (row: ProjectRow) => void;
  /**
   * The row whose task is open beside the board and the door it was opened
   * by: that one element carries `data-panel-door`, so closing the panel
   * returns focus to it and not to another row's.
   */
  readonly opened?: {
    readonly id: string;
    readonly door: 'open' | 'reply' | 'add-first';
    readonly origin?: 'row';
  };
  /**
   * The key of the task the dock task panel shows now. A plain click on that
   * row's name follows its link to the full task page instead of opening the
   * panel again (50bf).
   */
  readonly showing?: string;
  /** The hover box's bin: asks before moving the task to the bin (50bf); drawn only when the page can. */
  readonly onDelete?: (row: ProjectRow) => void;
  /** The hover box's timer; drawn only when the page can start one. */
  readonly onStartTimer?: (row: ProjectRow) => void;
  /** The id of the row whose task the reader's timer is running on: that row alone shows the pulsing dot. */
  readonly timing?: string;
  /** Stop on the running row; drawn only there, and only when the page can stop it. */
  readonly onStopTimer?: (row: ProjectRow) => void;
  /** The people the assignee editor offers (MP-5-10); none, no assignee editor. */
  readonly people?: readonly PersonOption[];
  /** The assignee chosen in place: a person's id, or null to leave it unassigned. */
  readonly onAssign?: (row: ProjectRow, person: string | null) => void;
  /** One of the row's `agents` chosen in place (Assign to AI), by its delegation id. */
  readonly onAssignAgent?: (row: ProjectRow, delegation: string) => void;
  /** The due date chosen in place, as a calendar day (`YYYY-MM-DD`), or null to clear it. */
  readonly onDue?: (row: ProjectRow, due: string | null) => void | boolean;
  /** The stage chosen in place. */
  readonly onStage?: (row: ProjectRow, stage: string) => void | boolean;
  /** The estimates the estimate editor offers, in minutes (MP-4-8's choices); none, no estimate editor. */
  readonly estimates?: readonly number[];
  /** The estimate chosen in place, in whole minutes, or null to clear it. */
  readonly onEstimate?: (row: ProjectRow, minutes: number | null) => void | boolean;
}

/** One person the assignee editor offers. */
export interface PersonOption {
  readonly id: string;
  readonly name: string;
}

/** One of the reader's own agents the assignee editor offers: its delegation and purpose. */
export interface AgentOption {
  readonly id: string;
  readonly name: string;
}
