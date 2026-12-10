// SPDX-License-Identifier: AGPL-3.0-only
//
// A website question uses the shared questionnaire card and its answer controls.

import type { ReactElement } from 'react';
import type { WebsiteOffer } from './model.ts';
import { QuestionCard, type QuestionCardProps } from '../brand-voice/question-card.tsx';

export function WebsiteQuestionCard(
  props: QuestionCardProps & { readonly offer?: WebsiteOffer },
): ReactElement {
  return <QuestionCard {...props} />;
}
