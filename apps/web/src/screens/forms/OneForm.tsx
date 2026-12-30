// SPDX-License-Identifier: AGPL-3.0-only
//
// One form's page (#4206): its state and what can be done with it, its fields, how it will look,
// and the snippet once it is published. A save sends the whole draft with the revision it was
// typed over; one that is refused, or whose answer never came, leaves the words where they are.

import { useState, type ReactElement } from 'react';
import { Button } from '@launchastro/ui';
import type { FormGetResult, FormView } from '../../../../../packages/core-wire/src/index.ts';
import { useRead } from '../../data/use-read.ts';
import type { OperationsClient } from '../../operations/client.ts';
import { RecordState } from '../../views/record-state.tsx';
import {
  afterSave,
  edited,
  isUnsaved,
  shownOf,
  toSend,
  typedOver,
  type Typed,
} from './form-draft.ts';
import type { FormSend, Problem } from './form-write.ts';
import { FormActs, type ActName } from './FormActs.tsx';
import { FormFields, type FieldsProps } from './FormFields.tsx';
import { FormPreview } from './FormPreview.tsx';
import { FormSnippet } from './FormSnippet.tsx';

/** The saved draft as it stands, with nothing typed over it. */
const NOTHING_TYPED = undefined;

type Change = (now: Typed | undefined) => Typed | undefined;

export interface OneFormProps {
  readonly client: OperationsClient;
  readonly grantKey: string;
  readonly formId: string;
  readonly send: FormSend;
  readonly manage: boolean;
  readonly typed: Typed | undefined;
  readonly setTyped: (next: Change) => void;
  readonly onBack: () => void;
}

export function OneForm(props: OneFormProps): ReactElement {
  const { client, grantKey, formId } = props;
  const read = useRead<FormGetResult>({
    grantKey,
    run: () => client.read<FormGetResult>('form.get', { formId }),
    deps: [client, formId],
  });
  return (
    <>
      <div>
        <Button variant="ghost" icon="angle-small-left" onClick={props.onBack}>
          All forms
        </Button>
      </div>
      <RecordState state={read.state} subject="form" onRetry={read.reload} keep>
        {(value) => <FormBody {...props} form={value.form} reload={read.reload} />}
      </RecordState>
    </>
  );
}

interface BodyProps extends OneFormProps {
  readonly form: FormView;
  readonly reload: () => void;
}

/** The page's one write at a time, and why the last one did nothing. */
function useActs(props: BodyProps, shown: Typed) {
  const { form, send, setTyped, reload } = props;
  const [busy, setBusy] = useState<ActName | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const run = async (act: ActName): Promise<void> => {
    if (busy !== null) return;
    setBusy(act);
    setProblem(null);
    const answer = await send(`${act}:${form.id}`, `form.${act}`, {
      formId: form.id,
      ...(act === 'save_draft'
        ? { expectedRevision: shown.base, name: shown.name, draft: toSend(shown.draft) }
        : {}),
      ...(act === 'publish' ? { expectedRevision: shown.base } : {}),
    });
    if (answer.kind === 'left') return;
    setBusy(null);
    if (answer.kind === 'refused') {
      setProblem(answer.problem);
      return;
    }
    if (act === 'save_draft') setTyped((now) => afterSave(now, shown, answer.revision));
    reload();
  };
  /** Somebody else's version instead of what was typed here. */
  const takeNewer = (): void => {
    setProblem(null);
    setTyped(() => NOTHING_TYPED);
    reload();
  };
  return { busy, problem, setProblem, run, takeNewer };
}

function FormBody(props: BodyProps): ReactElement {
  const { form, manage } = props;
  const typed = typedOver(props.typed, form);
  const shown = shownOf(props.typed, form);
  const acts = useActs(props, shown);
  const change: FieldsProps['change'] = (next) => {
    props.setTyped((now) => edited(shownOf(now, form), next));
    acts.setProblem(null);
  };
  return (
    <div className="forms__page" data-form={form.id} data-form-state={form.state}>
      <FormActs
        form={form}
        manage={manage}
        unsaved={isUnsaved(typed)}
        shown={shown}
        busy={acts.busy}
        problem={acts.problem}
        run={(act) => {
          void acts.run(act);
        }}
        takeNewer={acts.takeNewer}
      />
      <div className="forms__halves">
        <FormFields shown={shown} manage={manage} problem={acts.problem} change={change} />
        <div className="forms__side">
          <FormPreview draft={shown.draft} />
          <FormSnippet form={form} business={props.client.businessKey} />
        </div>
      </div>
    </div>
  );
}
