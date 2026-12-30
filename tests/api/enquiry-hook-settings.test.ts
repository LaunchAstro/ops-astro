// SPDX-License-Identifier: AGPL-3.0-only
//
// The enquiry hook's three settings (#3342): all or none; one alone or a bad one is refused, by
// the setting's name and never its value; and a key shorter than the contract's 24 bytes is bad.
// The open forms' one setting (#4208) is judged beside them, as its key may not be theirs.

import { expect, it } from 'vitest';
import { enquiryHookOption, enquiryHookSettings } from '../../apps/api/enquiry-hook.ts';
import { openFormsOption } from '../../apps/api/open-form-pass.ts';

const secret = `whsec_${Buffer.alloc(24, 5).toString('base64')}`;
const all = {
  ENQUIRY_HOOK_SECRET: secret,
  ENQUIRY_HOOK_BUSINESS: 'made-up',
  ENQUIRY_HOOK_FORM: 'made-up-contact',
};

it('none is absent, all three are configured', () => {
  expect(enquiryHookSettings({})).toEqual({ kind: 'absent' });
  expect(enquiryHookOption({ ENQUIRY_HOOK_SECRET: '' })).toEqual({});
  expect(enquiryHookOption(all)).toEqual({
    enquiryHook: { secret, business: 'made-up', form: 'made-up-contact' },
  });
});

it.each([
  ['ENQUIRY_HOOK_SECRET', undefined],
  ['ENQUIRY_HOOK_SECRET', 'whsec_PLANTED!'],
  ['ENQUIRY_HOOK_SECRET', `whsec_${Buffer.alloc(18, 5).toString('base64')}`],
  ['ENQUIRY_HOOK_BUSINESS', undefined],
  ['ENQUIRY_HOOK_BUSINESS', 'PLANTED/one'],
  ['ENQUIRY_HOOK_FORM', undefined],
  ['ENQUIRY_HOOK_FORM', 'PLANTED form'],
  // #4204: a form made in the app is open to anybody, so no secret may be bound to one.
  ['ENQUIRY_HOOK_FORM', 'embed-made-up-1a2b3c4d'],
])('%s as %s stops the start, naming the setting and never its value', (name, value) => {
  let message = '';
  try {
    enquiryHookOption({ ...all, [name]: value });
  } catch (error) {
    message = (error as Error).message;
  }
  expect(message).toContain(name);
  if (value !== undefined) expect(message).not.toContain(value);
});

it('the open forms’ key is absent, or 32 bytes of its own, never the signed way’s', () => {
  const bytes = Buffer.alloc(32, 7);
  const key = bytes.toString('base64');
  expect(openFormsOption({})).toEqual({});
  expect(openFormsOption({ ...all, OPEN_FORMS_KEY: key })).toEqual({ openForms: { key: bytes } });
  const signed = { ...all, ENQUIRY_HOOK_SECRET: `whsec_${key}` };
  for (const [settings, planted] of [
    [{ OPEN_FORMS_KEY: 'PLANTED!' }, 'PLANTED'],
    [{ OPEN_FORMS_KEY: Buffer.alloc(31, 7).toString('base64') }, 'BwcHBwcH'],
    [{ ...signed, OPEN_FORMS_KEY: key }, 'BwcHBwcH'],
    [{ ...signed, OPEN_FORMS_KEY: bytes.toString('base64url') }, 'BwcHBwcH'],
  ] as const) {
    let message = '';
    try {
      openFormsOption(settings);
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain('OPEN_FORMS_KEY');
    expect(message).not.toContain(planted);
  }
});
