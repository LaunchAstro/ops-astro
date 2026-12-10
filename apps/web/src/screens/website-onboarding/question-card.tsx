// SPDX-License-Identifier: AGPL-3.0-only
//
// A website question uses the shared questionnaire card and its answer controls.

import type { ReactElement } from 'react';
import { QuestionCard, type QuestionCardProps } from '../brand-voice/question-card.tsx';

export function WebsiteQuestionCard(props: QuestionCardProps): ReactElement {
  return <QuestionCard {...props} />;
}
