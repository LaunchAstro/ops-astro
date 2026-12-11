// SPDX-License-Identifier: AGPL-3.0-only
/* eslint-disable max-lines-per-function -- one suite on one made-up client, its cases in order */
//
// The website form's prefill offers ("Use this"), worked out from one client's own brand voice
// answers and their earlier website answers, as the voice app's src/prefill.ts works them out at
// 0cef403: an ABN cut to its digits, addresses split into rows, ticked networks made rows, a
// web address cut to its host, and a row's columns read from one earlier row. An offer is only
// ever an offer: a question with an answer, or one answered in a submission, is never offered
// over, and every value offered is one `questionnaire.answer` takes as it stands; an address
// that will not split is shown as written with nothing to fill. Pure: no database. Every name
// and address is made up.

import { describe, expect, it } from 'vitest';
import {
  VOICE_V5,
  WEBSITE_V1,
  checkVoiceAnswer,
  websiteOffers,
  type VoiceAnswers,
} from '../../packages/core-records/src/voice/index.ts';

const voiceCode = (sourceId: string): string => {
  const found = VOICE_V5.questions.find((question) => question.sourceId === sourceId);
  if (found === undefined) throw new Error(sourceId);
  return found.code;
};
const webCode = (sourceId: string): string => {
  const found = WEBSITE_V1.questions.find((question) => question.sourceId === sourceId);
  if (found === undefined) throw new Error(sourceId);
  return found.code;
};
const said = (main: string | readonly string[], followup = '', note = '') => ({
  main: typeof main === 'string' ? main : [...main],
  followup,
  note,
});
const optionOf = (sourceId: string, text: string): string => {
  const asked = VOICE_V5.questions.find((question) => question.sourceId === sourceId);
  const option = asked?.options.find((one) => one.text === text);
  if (option === undefined) throw new Error(`${sourceId} ${text}`);
  return option.code;
};

const ABN = webCode('w-facts-abn');
const LOCATIONS = webCode('w-facts-locations');
const SOCIALS = webCode('w-facts-socials');
const AREAS = webCode('w-search-areas');
const CURRENT_URL = webCode('w-start-current-url');
const SIGNOFF = webCode('w-signoff-people');
const REGISTRANT = webCode('w-access-registrant');

/** A made-up client's brand voice answers touching every brand voice source the map reads. */
const VOICE: VoiceAnswers = {
  [voiceCode('profile-abn-v3')]: said('Yes', '12 100 000 691'),
  [voiceCode('profile-business-locations-v3')]: said([
    'Made-up Studio, 12 Example Lane, Elm Creek QLD 4999',
    'somewhere out the back',
  ]),
  [voiceCode('estate-0-6')]: said([
    optionOf('estate-0-6', 'Instagram'),
    optionOf('estate-0-6', 'A review platform'),
  ]),
  [voiceCode('profile-service-area')]: said('Elm Creek and the made-up coast'),
  [voiceCode('voice-2-3')]: said(
    'Yes',
    'Page URL: https://www.madeup-studio.example/about\nWords to change:\nall of it',
  ),
  [voiceCode('claims-0-0')]: said('Robin Madeup'),
};

const offersOf = (voice: VoiceAnswers, website: VoiceAnswers = {}, submitted: VoiceAnswers = {}) =>
  websiteOffers(WEBSITE_V1, VOICE_V5, voice, website, submitted);

// The locations offer read from each other part an address source can name.
const routed = (instrument: 'voice' | 'website', sourceId: string, part: string | null) => ({
  ...WEBSITE_V1,
  prefill: WEBSITE_V1.prefill.map((entry) =>
    entry.to === 'w-facts-locations' ? { ...entry, from: [{ instrument, sourceId, part }] } : entry,
  ),
});

describe("the website form's prefill offers", () => {
  it("offers each mapped question its value from the client's brand voice answers, transformed as the voice app does", () => {
    const offers = offersOf(VOICE);
    expect(offers[ABN]?.value).toEqual(said('12100000691'));
    expect(offers[LOCATIONS]?.value).toEqual(
      said([
        [
          'Location name: Made-up Studio',
          'Street address: 12 Example Lane',
          'Suburb state postcode: Elm Creek QLD 4999',
          'Phone if different: ',
          'Hours, if different from your main location: ',
        ].join('\n'),
      ]),
    );
    // An entry the split cannot read with confidence is shown as written, never guessed into a row.
    expect(offers[LOCATIONS]?.text).toContain('as written: "somewhere out the back"');
    expect(offers[SOCIALS]?.value).toEqual(said(['Network: Instagram\nLink: ']));
    expect(offers[AREAS]?.value).toEqual(said('Elm Creek and the made-up coast'));
    expect(offers[CURRENT_URL]?.value).toEqual(said('www.madeup-studio.example'));
    expect(offers[SIGNOFF]?.value).toEqual(
      said(['Name: Robin Madeup\nRole (approver or day to day): \nEmail: \nMobile: ']),
    );
    for (const offer of Object.values(offers)) expect(offer.from).toEqual(['brand_voice']);
  });

  it('builds a row from earlier website answers too, its columns from one earlier row', () => {
    const website: VoiceAnswers = {
      [SIGNOFF]: said([
        'Name: \nRole (approver or day to day): approver\nEmail: \nMobile: 07 5550 0101',
        'Name: Sam Madeup\nRole (approver or day to day): day to day\nEmail: \nMobile: 07 5550 0102',
      ]),
    };
    const offers = offersOf({}, website);
    expect(offers[REGISTRANT]?.value).toEqual(
      said(['ABN: \nContact name: Sam Madeup\nEmail: \nMobile: 07 5550 0102\nPostal address: ']),
    );
    expect(offers[REGISTRANT]?.from).toEqual(['website']);
  });

  it('offers nothing over a question that holds an answer, or one answered in a submission', () => {
    const answered = offersOf(VOICE, { [ABN]: said('', '', 'ask the accountant') });
    expect(answered[ABN]).toBeUndefined();
    const submitted = offersOf(VOICE, {}, { [AREAS]: said('Elm Creek only') });
    expect(submitted[AREAS]).toBeUndefined();
    expect(submitted[ABN]).toBeDefined();
  });

  it('offers nothing from a brand voice answer that does not hold the value', () => {
    const offers = offersOf({
      [voiceCode('profile-abn-v3')]: said('No', '12 100 000 691'),
      [voiceCode('voice-2-3')]: said(
        'No',
        'Page URL: https://www.madeup-studio.example/\nWords to change:\n',
      ),
      [voiceCode('profile-service-area')]: said('   '),
    });
    expect(offers).toEqual({});
    expect(offersOf({})).toEqual({});
  });

  it('never offers what the account holds: the sign-in email is not a brand voice answer', () => {
    const offers = offersOf(VOICE);
    for (const sourceId of ['w-facts-public-email', 'w-facts-enquiry-email'])
      expect(offers[webCode(sourceId)]).toBeUndefined();
  });

  it('shows an address that will not split as written, with nothing to fill, when none splits', () => {
    const offers = offersOf({
      [voiceCode('profile-business-locations-v3')]: said(['somewhere out the back']),
    });
    expect(offers[LOCATIONS]).toEqual({
      code: LOCATIONS,
      value: null,
      text: 'as written: "somewhere out the back"',
      from: ['brand_voice'],
    });
  });

  it('measures an address entry as saved: padding at either end does not bring it under the limit', () => {
    const address = '12 Example Lane, Elm Creek QLD 4999';
    for (const padded of [`${' '.repeat(410)}${address}`, `${address}${' '.repeat(410)}`])
      // The question takes its entries as rows, or as one text with an entry per line.
      for (const main of [[padded], padded]) {
        const offers = offersOf({ [voiceCode('profile-business-locations-v3')]: said(main) });
        expect(offers[LOCATIONS]?.value, JSON.stringify(main).slice(0, 20)).toBeNull();
        expect(offers[LOCATIONS]?.text).toBe(`as written: "${address}"`);
      }
  });

  it('measures an address as saved whatever part it is read from: a follow-up, a page line, a row of fields', () => {
    const address = '12 Example Lane, Elm Creek QLD 4999';
    const pad = ' '.repeat(410);
    const shapes = [
      {
        definition: routed('voice', 'profile-abn-v3', 'followup'),
        voice: (padded: string) => ({ [voiceCode('profile-abn-v3')]: said('Yes', padded) }),
        website: {},
      },
      {
        definition: routed('voice', 'voice-2-3', 'followup'),
        voice: (padded: string) => ({
          [voiceCode('voice-2-3')]: said('Yes', `Page URL: ${padded}\nWords to change:\nall of it`),
        }),
        website: {},
      },
    ];
    for (const padded of [`${pad}${address}`, `${address}${pad}`]) {
      for (const shape of shapes) {
        const offers = websiteOffers(
          shape.definition,
          VOICE_V5,
          shape.voice(padded),
          shape.website,
          {},
        );
        expect(offers[LOCATIONS]?.value).toBeNull();
        expect(offers[LOCATIONS]?.text).toBe(`as written: "${address}"`);
      }
      const fields = websiteOffers(
        routed('website', 'w-signoff-people', null),
        VOICE_V5,
        {},
        {
          [SIGNOFF]: said([`Name: ${padded}\nRole (approver or day to day): \nEmail: \nMobile: `]),
        },
        {},
      );
      expect(fields[LOCATIONS]?.value).toBeNull();
      expect(fields[LOCATIONS]?.text).toBe(`as written: "${address}"`);
    }
  });

  it('offers only values questionnaire.answer takes for that question as they stand', () => {
    const offers = offersOf(VOICE);
    expect(Object.keys(offers).length).toBeGreaterThanOrEqual(6);
    for (const [code, offer] of Object.entries(offers)) {
      expect(offer.code).toBe(code);
      expect(offer.value, code).not.toBeNull();
      if (offer.value !== null)
        expect(checkVoiceAnswer(WEBSITE_V1, {}, code, offer.value).ok, code).toBe(true);
    }
  });
});
