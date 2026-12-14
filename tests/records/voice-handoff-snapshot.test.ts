// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import {
  submittedSnapshot,
  type HandoffState,
} from '../../packages/core-commands/src/reads/handoff-snapshot.ts';

const answers = { Q1: { main: 'Made up answer', followup: '', note: '' } };
const submitted = {
  submissionId: 'submitted',
  version: 'v5',
  submittedAt: '2026-12-10T00:00:00Z',
  submittedBy: 'operator',
  answers,
};
const state: HandoffState = {
  version: 'v5',
  answers,
  progress: { ready: true },
  submissions: [submitted],
};

describe('a submitted handoff snapshot', () => {
  it('returns the latest submitted snapshot unchanged', () => {
    expect(submittedSnapshot(state)).toEqual(submitted);
  });
  it('returns only the declared submission fields even when stored metadata has more fields', () => {
    const copied = { ...submitted, copiedFrom: 'copy-source', copiedAt: 'copy-time' };
    expect(submittedSnapshot({ ...state, submissions: [copied] })).toEqual(submitted);
  });
  it('refuses an unsubmitted questionnaire by name', () => {
    expect(submittedSnapshot({ ...state, submissions: [] })).toMatchObject({
      code: 'VOICE_NOT_SUBMITTED',
    });
  });
  it('refuses changed answers without echoing their content', () => {
    const result = submittedSnapshot({
      ...state,
      answers: { Q1: { ...answers.Q1, note: 'Private change' } },
    });
    expect(result).toMatchObject({ code: 'VOICE_ANSWERS_CHANGED' });
    expect(JSON.stringify(result)).not.toContain('Private change');
  });
  it('refuses a questionnaire below readiness even when it was submitted earlier', () => {
    expect(submittedSnapshot({ ...state, progress: { ready: false }, answers: {} })).toMatchObject({
      code: 'VOICE_NOT_READY',
    });
  });
  it('requires a new submission after a release changes', () => {
    expect(submittedSnapshot({ ...state, version: 'v6' })).toMatchObject({
      code: 'VOICE_ANSWERS_CHANGED',
    });
  });
  it('refuses a submission without its bound answer snapshot', () => {
    const { answers: _answers, ...unbound } = submitted;
    expect(submittedSnapshot({ ...state, submissions: [unbound] })).toMatchObject({
      code: 'VOICE_ANSWERS_CHANGED',
    });
  });
  it('compares content independently of object key order', () => {
    const reversed = { Q1: { note: '', followup: '', main: 'Made up answer' } };
    expect(submittedSnapshot({ ...state, answers: reversed })).toEqual(submitted);
  });
});

describe('the latest submission determines a handoff', () => {
  it('never falls back to an older matching submission', () => {
    const newest = {
      ...submitted,
      submissionId: 'newest',
      answers: { Q1: { ...answers.Q1, main: 'Later answer' } },
    };
    expect(submittedSnapshot({ ...state, submissions: [newest, submitted] })).toMatchObject({
      code: 'VOICE_ANSWERS_CHANGED',
    });
  });
});
