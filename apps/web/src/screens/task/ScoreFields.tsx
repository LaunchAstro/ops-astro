// SPDX-License-Identifier: AGPL-3.0-only
import {
  use,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
  type ReactElement,
} from 'react';
import { Icon, Select } from '@launchastro/ui';
import type {
  InternalTaskDetail,
  TaskScores,
} from '../../../../../packages/core-wire/src/index.ts';
import { useReportWrite } from '../../records/page-writes.ts';
import { HeldScores } from './scores-custody-context.tsx';
import type { ScoresCustody, ScoreHold } from './scores-custody.ts';
import { isScoreValue, type ScoreMark } from './scores-slot.ts';

interface Props {
  readonly task: InternalTaskDetail;
  readonly scope: 'page' | 'panel';
  readonly disabled?: boolean;
  readonly onChanged: () => void;
}
const MARKS: readonly { readonly key: ScoreMark; readonly label: string }[] = [
  { key: 'impact', label: 'Impact' },
  { key: 'confidence', label: 'Confidence' },
  { key: 'ease', label: 'Ease' },
];
const CHOICES = [
  { value: '', label: 'Not set' },
  ...Array.from({ length: 10 }, (_, index) => ({
    value: String(index + 1),
    label: String(index + 1),
  })),
];
function useScoreState(custody: ScoresCustody, id: string, onChanged: () => void) {
  const hold = useSyncExternalStore(
    custody.subscribe,
    () => custody.snapshot(id),
    () => custody.snapshot(id),
  );
  const seen = useRef(hold.changed);
  useEffect(() => {
    if (seen.current === hold.changed) return;
    seen.current = hold.changed;
    onChanged();
  }, [hold.changed, onChanged]);
  // A score change saving is a write in flight on the page (#2359).
  useReportWrite(hold.pending !== null || hold.busy);
  return hold;
}
interface RecoveryProps {
  readonly hold: ScoreHold;
  readonly custody: ScoresCustody;
  readonly id: string;
}
function ScoreRecovery(props: RecoveryProps): ReactElement {
  const { hold } = props;
  return (
    <>
      {hold.failure === null ? null : (
        <p className="field__error" role="alert">
          {hold.failure.because}
        </p>
      )}
      {hold.uncertain ? (
        <p role="status">
          This score change may already have been stored. Retry the same change to reconcile it.
        </p>
      ) : null}
      {hold.ephemeral ? (
        <p role="status">Memory-only score recovery. Reloading this tab loses this attempt.</p>
      ) : null}
      {!hold.kept && !hold.ephemeral ? (
        <p role="alert">
          {hold.abandoned
            ? 'This change was let go, but this browser could not clear its saved copy yet.'
            : hold.pending === null
              ? 'The stored answer is confirmed, but this tab could not clear recovery. No further score change was sent.'
              : hold.uncertain
                ? 'This tab could not keep score recovery. No retry was sent.'
                : 'This tab could not keep score recovery. No score change was sent.'}
        </p>
      ) : null}
      <ScoreRecoveryControls {...props} />
    </>
  );
}
/** Retry (or clear a saved copy), Stop waiting once a held retry was refused, or send unkept. */
function ScoreRecoveryControls(props: RecoveryProps): ReactElement {
  const { hold, custody, id } = props;
  const held = hold.pending;
  return (
    <>
      {held !== null || (!hold.kept && !hold.ephemeral) ? (
        <button
          type="button"
          className="btn"
          data-score-retry
          disabled={hold.busy}
          onClick={() => custody.retry(id)}
        >
          {hold.abandoned
            ? 'Clear saved copy'
            : held === null
              ? 'Retry score recovery cleanup'
              : 'Retry score change'}
        </button>
      ) : null}
      {held === null ||
      !hold.uncertain ||
      (hold.failure?.kind ?? 'unknown') === 'unknown' ? null : (
        <button
          type="button"
          className="btn"
          disabled={hold.busy}
          onClick={() => custody.letGo(id, held.operationId)}
        >
          Stop waiting for this change
        </button>
      )}
      {held !== null && !hold.kept && !hold.uncertain && !hold.ephemeral ? (
        <button
          type="button"
          className="btn"
          disabled={hold.busy}
          onClick={() => custody.sendEphemeral(id)}
        >
          Send without reload recovery
        </button>
      ) : null}
    </>
  );
}
function ScoreEditor(
  props: Props & { readonly custody: ScoresCustody; readonly scores: TaskScores },
): ReactElement {
  const hold = useScoreState(props.custody, props.task.id, props.onChanged);
  const disabled =
    props.disabled === true ||
    hold.busy ||
    hold.pending !== null ||
    (!hold.kept && !hold.ephemeral) ||
    hold.failure?.kind === 'closed';
  const choose = (mark: ScoreMark, text: string): void => {
    const value = text === '' ? null : Number(text);
    if (disabled || !isScoreValue(value) || value === props.scores[mark]) return;
    props.custody.choose(props.task.id, props.task.revision, mark, value);
  };
  const fields = (
    <>
      {MARKS.map(({ key, label }) => (
        <div key={key} id={`${props.scope}-score-${key}`}>
          <Select
            label={label}
            value={props.scores[key] === null ? '' : String(props.scores[key])}
            disabled={disabled}
            options={CHOICES}
            onChange={(value) => choose(key, value)}
          />
        </div>
      ))}
      <ScoreRecovery hold={hold} custody={props.custody} id={props.task.id} />
      {hold.failure?.kind === 'stale' && hold.pending === null ? (
        <button type="button" className="btn" onClick={props.onChanged}>
          Read current marks
        </button>
      ) : null}
    </>
  );
  return props.scope === 'panel' ? <ScorePopover>{fields}</ScorePopover> : fields;
}
/** Only an admitted internal read provides marks. Page and panel share its frame owner. */
export function ScoreFields(props: Props): ReactElement | null {
  const custody = use(HeldScores);
  return custody === null || props.task.scores === undefined || !('client' in props.task) ? null : (
    <ScoreEditor key={props.task.id} {...props} scores={props.task.scores} custody={custody} />
  );
}

// Select scrolls to its active option. In a bottom sheet the list itself
// can extend past the dock, so bring it into view when the list opens.
function fitScoreMenu(body: HTMLDivElement | null) {
  const panel = body?.closest('.dpanel__body');
  if (!body || !panel) return;
  const observer = new MutationObserver(() => {
    const menu = body.querySelector<HTMLElement>('[role="listbox"]');
    if (!menu) return;
    const available = Math.floor(panel.clientHeight / 2);
    if (menu.offsetHeight > available) {
      menu.style.maxHeight = `${available}px`;
      const active = menu.querySelector('.is-active');
      if (active) {
        const below = active.getBoundingClientRect().bottom - menu.getBoundingClientRect().bottom;
        if (below > 0) menu.scrollTop += Math.ceil(below);
      }
    }
    const overflow = menu.getBoundingClientRect().bottom - panel.getBoundingClientRect().bottom;
    if (overflow > 0) panel.scrollTop += Math.ceil(overflow);
  });
  observer.observe(body, { subtree: true, attributeFilter: ['aria-expanded'] });
  return () => observer.disconnect();
}

function closeMarks(event: KeyboardEvent<HTMLDetailsElement>): void {
  if (event.key !== 'Escape' || event.defaultPrevented || !event.currentTarget.open) return;
  event.preventDefault();
  event.stopPropagation();
  event.currentTarget.open = false;
  event.currentTarget.querySelector('summary')?.focus();
}

function ScorePopover(props: { readonly children: ReactElement }): ReactElement {
  const details = useRef<HTMLDetailsElement>(null);
  const [reset, setReset] = useState(0);
  useEffect(() => {
    const dismiss = (event: Event): void => {
      const box = details.current;
      if (!box?.open || !(event.target instanceof Node)) return;
      const outside = !box.contains(event.target);
      if (!outside && !box.querySelector('summary')?.contains(event.target)) return;
      if (outside) box.open = false;
      // A click without pointerdown can leave Select open. Reset just its
      // controls so the score editor keeps reporting any pending write.
      if (box.querySelector('[role="listbox"]')) setReset((previous) => previous + 1);
    };
    document.addEventListener('pointerdown', dismiss, true);
    document.addEventListener('click', dismiss, true);
    return () => {
      document.removeEventListener('pointerdown', dismiss, true);
      document.removeEventListener('click', dismiss, true);
    };
  }, []);
  return (
    <details ref={details} className="field-callout dtp__scores" onKeyDown={closeMarks}>
      <summary aria-label="Priority marks" title="Priority marks">
        <Icon name="settings-sliders" size="xs" />
      </summary>
      <div key={reset} className="field-callout__body" ref={fitScoreMenu}>
        {props.children}
      </div>
    </details>
  );
}
