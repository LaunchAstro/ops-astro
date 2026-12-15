// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
/* eslint-disable max-lines-per-function -- one suite on one stand-in, its cases in order */
//
// A client's record on the Clients panel shows the client's brand voice read only: with no
// answers yet, it says so; otherwise the progress by section, the submitted dates and the
// answers by section in the questionnaire's own words, each answer with its earlier values, who
// changed it and when. A reader refused `questionnaire.get` sees no Brand voice section at all,
// and the section never sends a write. A server stand-in answers; every name is made up.

import { afterEach, describe, expect, it } from 'vitest';
import { ClientsScreen } from '../../apps/web/src/screens/Clients.tsx';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { VOICE_V5, voiceQuestion } from '../../packages/core-records/src/voice/index.ts';
import { mount, settle, type Mounted } from '../surfaces/mount.tsx';
import { json } from './mp-2-1-support.tsx';

const CLIENT = { clientId: '7a3c1f0e-0000-4000-8000-000000000001', name: 'Harbour Physio' };
/** A one-line question of the first section and a pick-one question of the second. */
const LINE = 'q_9b3091711feb';
const PICK = 'q_218b8b512372';
const CLIENTS = 'opt_4936d42029db';
const PATIENTS = 'opt_8ae520644a07';
const SUBMITTED_AT = '2026-12-02T03:30:00.000Z';
const WHEN = new Intl.DateTimeFormat('en-AU', { dateStyle: 'medium', timeStyle: 'short' });
const DAY = new Intl.DateTimeFormat('en-AU', { dateStyle: 'medium' });
const said = (main: string | readonly string[], followup = '', note = '') => ({
  main,
  followup,
  note,
});

/** One earlier value of a pick-one answer: from, to, by whom and when. */
const change = (from: string | null, to: string, by: string, at: string | undefined) => ({
  from: from === null ? null : said(from),
  to: said(to),
  by,
  byKind: 'person',
  at,
});

const sectionOf = (code: string): string => voiceQuestion(VOICE_V5, code)?.section ?? '';
const promptOf = (code: string): string => voiceQuestion(VOICE_V5, code)?.prompt ?? '';
const recordGet = () => ({
  ok: true,
  record: {
    recordId: CLIENT.clientId,
    name: CLIENT.name,
    revision: 3,
    archived: false,
    externalIds: [],
    fields: [{ key: 'abn', label: 'ABN', format: 'abn', value: null }],
  },
  contacts: [],
  services: [],
  brandVoiceRecordId: null,
});

/** The progress the server sends, by section, as `questionnaire.get` counts it. */
function progressOf(answered: Readonly<Record<string, number>>) {
  const sections = VOICE_V5.sections.map((section) => ({
    section: section.title,
    answered: answered[section.title] ?? 0,
    total: section.questionCodes.length,
  }));
  const done = sections.reduce((sum, one) => sum + one.answered, 0);
  return {
    sections,
    answered: done,
    total: VOICE_V5.questions.length,
    required: 117,
    remaining: Math.max(0, 117 - done),
    ready: done >= 117,
  };
}

function questionnaireOf(options: {
  readonly answers?: Readonly<Record<string, ReturnType<typeof said>>>;
  readonly history?: Readonly<Record<string, readonly unknown[]>>;
  readonly submissions?: readonly unknown[];
}) {
  const answers = options.answers ?? {};
  const answered: Record<string, number> = {};
  for (const code of Object.keys(answers)) {
    answered[sectionOf(code)] = (answered[sectionOf(code)] ?? 0) + 1;
  }
  return {
    ok: true,
    questionnaire: {
      clientId: CLIENT.clientId,
      version: VOICE_V5.version,
      archived: false,
      recordId: Object.keys(answers).length === 0 ? null : 'b5d1c2a0-0000-4000-8000-0000000000aa',
      answers,
      shows: VOICE_V5.questions.map((question) => question.code),
      followups: [],
      progress: progressOf(answered),
      submissions: options.submissions ?? [],
      history: options.history ?? {},
    },
  };
}

interface Stand {
  readonly client: OperationsClient;
  readonly sent: { readonly path: string; readonly body: Record<string, unknown> }[];
}

/** A server: one client in the book, its record, and `questionnaire.get` answered by `voice`. */
function standIn(voice: () => Response): Stand {
  const sent: Stand['sent'] = [];
  const client = new OperationsClient({
    origin: 'http://api.test',
    businessKey: 'alpha',
    signedIn: true,
    fetch: (url, init) => {
      const path = new URL(String(url)).pathname;
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      sent.push({ path, body });
      const answer = path.endsWith('/client/list')
        ? json({ ok: true, clients: [CLIENT] })
        : path.endsWith('/record/get')
          ? json(recordGet())
          : path.endsWith('/team/list')
            ? json({ ok: true, people: [] })
            : path.endsWith('/service/list')
              ? json({ ok: true, services: [] })
              : path.endsWith('/reference/list')
                ? json({ clientId: CLIENT.clientId, references: [] })
                : path.endsWith('/questionnaire/get')
                  ? voice()
                  : new Response('{}', { status: 404 });
      return Promise.resolve(answer);
    },
  });
  return { client, sent };
}

const live: Mounted[] = [];
afterEach(async () => {
  for (const page of live.splice(0)) {
    // eslint-disable-next-line no-await-in-loop -- one act() scope at a time
    await page.unmount();
  }
});

async function opened(stand: Stand): Promise<Mounted> {
  const page = await mount(<ClientsScreen client={stand.client} grantKey="alpha:ada" />);
  live.push(page);
  await settle();
  await page.click(`[aria-label="Open ${CLIENT.name}'s record"]`);
  await settle();
  await settle();
  return page;
}

const section = (page: Mounted): Element | null => page.find('[data-brand-voice]');

describe("a client's brand voice on the client record", () => {
  it('a client with answers and one submission shows progress by section, the submitted date and the answers by section', async () => {
    const stand = standIn(() =>
      json(
        questionnaireOf({
          answers: {
            [LINE]: said('Harbour Physio Townsville'),
            [PICK]: said(CLIENTS, '', 'Mostly locals'),
          },
          submissions: [
            {
              submissionId: 'c9e2f3a1-0000-4000-8000-0000000000bb',
              version: VOICE_V5.version,
              submittedBy: 'a1b2c3d4-0000-4000-8000-0000000000cc',
              submittedAt: SUBMITTED_AT,
            },
          ],
        }),
      ),
    );
    const page = await opened(stand);
    const voice = section(page);
    expect(voice).not.toBeNull();
    expect(voice?.querySelector('[data-brand-voice-progress]')?.textContent).toBe(
      `2 of ${String(VOICE_V5.questions.length)} answered`,
    );
    const first = VOICE_V5.sections[0];
    const counted = voice?.querySelector(`[data-voice-progress="${first?.title ?? ''}"]`);
    expect(counted?.textContent).toBe(
      `${first?.title ?? ''}: 1 of ${String(first?.questionCodes.length)}`,
    );
    expect(voice?.querySelector('[data-brand-voice-submissions]')?.textContent).toContain(
      DAY.format(new Date(SUBMITTED_AT)),
    );
    const line = voice?.querySelector(
      `[data-voice-answers="${sectionOf(LINE)}"] [data-question="${LINE}"]`,
    );
    expect(line?.querySelector('dt')?.textContent).toBe(promptOf(LINE));
    expect(line?.querySelector('dd')?.textContent).toContain('Harbour Physio Townsville');
    const pick = voice?.querySelector(
      `[data-voice-answers="${sectionOf(PICK)}"] [data-question="${PICK}"]`,
    );
    expect(pick?.querySelector('dd')?.textContent).toContain('Clients');
    expect(pick?.querySelector('dd')?.textContent).not.toContain(CLIENTS);
    expect(pick?.querySelector('dd')?.textContent).toContain('Mostly locals');
  });

  it('a client with no answers shows the empty state, and no progress or answers', async () => {
    const page = await opened(standIn(() => json(questionnaireOf({}))));
    const voice = section(page);
    expect(voice?.querySelector('[data-brand-voice-empty]')?.textContent).toBe(
      'No brand voice answers yet.',
    );
    expect(voice?.querySelector('[data-brand-voice-progress]')).toBeNull();
    expect(voice?.querySelector('[data-question]')).toBeNull();
  });

  it('an answer not yet submitted says it is not submitted', async () => {
    const page = await opened(
      standIn(() => json(questionnaireOf({ answers: { [LINE]: said('Harbour') } }))),
    );
    expect(section(page)?.querySelector('[data-brand-voice-submissions]')?.textContent).toBe(
      'Not submitted yet.',
    );
  });

  it('an answer changed twice shows both changes, each with who and when', async () => {
    const at = ['2026-12-03T01:00:00.000Z', '2026-12-02T01:00:00.000Z', '2026-12-01T01:00:00.000Z'];
    const page = await opened(
      standIn(() =>
        json(
          questionnaireOf({
            answers: { [PICK]: said(PATIENTS) },
            history: {
              [PICK]: [
                change(CLIENTS, PATIENTS, 'Kim Lee', at[0]),
                change('opt_025c77cbfeba', CLIENTS, 'Sam Roe', at[1]),
                change(null, 'opt_025c77cbfeba', 'Sam Roe', at[2]),
              ],
            },
          }),
        ),
      ),
    );
    const changes = [
      ...(section(page)?.querySelectorAll(`[data-question="${PICK}"] [data-answer-history] li`) ??
        []),
    ].map((item) => item.textContent);
    expect(changes).toEqual([
      `Clients to Patients, by Kim Lee, ${WHEN.format(new Date(at[0] ?? ''))}`,
      `Customers to Clients, by Sam Roe, ${WHEN.format(new Date(at[1] ?? ''))}`,
      `not set to Customers, by Sam Roe, ${WHEN.format(new Date(at[2] ?? ''))}`,
    ]);
  });

  it.each([
    ['SCOPE_NOT_GRANTED', 403, []],
    ['NOT_FOUND', 404, ['clientId']],
  ])(
    'a reader refused the read (%s) sees no Brand voice section, while the rest of the record draws',
    async (code, status, names) => {
      const refusal = { refused: true, code, names, fixes: [] };
      const page = await opened(standIn(() => json(refusal, status)));
      expect(page.find('[data-client-record] h2')?.textContent).toBe(CLIENT.name);
      expect(section(page)).toBeNull();
      expect(page.text()).not.toContain('Brand voice');
    },
  );
  it('asks for the opened client with its history, and sends nothing but reads', async () => {
    const stand = standIn(() => json(questionnaireOf({ answers: { [LINE]: said('Harbour') } })));
    await opened(stand);
    const asked = stand.sent.filter((each) => each.path.endsWith('/questionnaire/get'));
    expect(asked.map((each) => each.body)).toEqual([{ clientId: CLIENT.clientId, history: true }]);
    const permission = stand.sent.filter((each) => each.path.endsWith('/client/ai_permission'));
    expect(permission.map((each) => each.body)).toEqual([{ clientId: CLIENT.clientId }]);
    const reads = [
      '/client/list',
      '/record/get',
      '/team/list',
      '/service/list',
      '/questionnaire/get',
      '/reference/list',
      '/client_login/get',
      '/live',
      '/live/realtime',
      '/task/todos',
      '/session/capabilities',
      '/client_tag/list',
      '/client/ai_permission',
    ];
    const writes = stand.sent.filter((each) => !reads.some((read) => each.path.endsWith(read)));
    expect(writes).toEqual([]);
  });
  it('draws no box, button or link that could change an answer', async () => {
    const page = await opened(
      standIn(() =>
        json(questionnaireOf({ answers: { [LINE]: said('Harbour'), [PICK]: said(CLIENTS) } })),
      ),
    );
    expect(section(page)?.querySelector('input, textarea, select, button, form')).toBeNull();
  });
});
